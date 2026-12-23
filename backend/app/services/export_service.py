import csv
import io
import re
import unicodedata
import uuid
from datetime import date, timedelta
from decimal import Decimal

from fpdf import FPDF
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.timezone import now_local
from app.models.enums import DailySummaryStatus, PunchType, SalaryType, UserRole
from app.models.organization import Organization
from app.models.punch import DailySummary, TimeEntry, TimeEntryAdjustment
from app.models.user import User
from app.services.calculation_service import (
    compute_hourly_rate,
    quantize_money,
    recalculate_daily_summary,
    resolve_effective_punches,
)
from app.services.schedule_service import get_active_schedules_for_org

WEEKDAY_PT = ("Seg", "Ter", "Qua", "Qui", "Sex", "Sab", "Dom")

STATUS_PT = {
    DailySummaryStatus.COMPLETE.value: "Completo",
    DailySummaryStatus.INCOMPLETE.value: "Incompleto",
    DailySummaryStatus.ABSENT.value: "Falta",
    DailySummaryStatus.DAY_OFF.value: "Folga",
    DailySummaryStatus.JUSTIFIED.value: "Justificado",
}


def _fmt_min(total: int, signed: bool = False) -> str:
    sign = "-" if total < 0 else ("+" if signed and total > 0 else "")
    a = abs(total)
    return f"{sign}{a // 60:02d}:{a % 60:02d}"


def _fmt_brl(val: Decimal) -> str:
    return f"R$ {quantize_money(val):.2f}".replace(".", ",")


def _safe_latin1(text: str) -> str:
    return text.encode("latin-1", "replace").decode("latin-1")


def _format_punch_time(effective: dict[PunchType, object], punch_type: PunchType) -> str:
    dt = effective.get(punch_type)
    return dt.strftime("%H:%M") if dt is not None else "--:--"


def _slugify(text: str) -> str:
    norm = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode("ascii")
    slug = re.sub(r"[^a-zA-Z0-9]+", "-", norm.lower()).strip("-")
    return slug[:40] or "colaborador"


async def build_export_filename(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    start_date: date,
    end_date: date,
    ext: str,
    user_id: uuid.UUID | None = None,
) -> str:
    period = f"{start_date.isoformat()}-a-{end_date.isoformat()}"
    if user_id is None:
        return f"relatorio-ponto-geral-{period}.{ext}"

    u = (
        await db.execute(
            select(User.full_name, User.employee_code).where(
                User.id == user_id,
                User.organization_id == organization_id,
            )
        )
    ).first()
    if u is None:
        return f"relatorio-ponto-{period}.{ext}"
    code_prefix = f"{_slugify(u.employee_code)}-" if u.employee_code else ""
    return f"relatorio-ponto-{code_prefix}{_slugify(u.full_name)}-{period}.{ext}"


async def _collect_timesheet_report(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    start_date: date,
    end_date: date,
    user_id: uuid.UUID | None = None,
) -> tuple[Organization, list[dict]]:
    """
    Coleta dados completos por colaborador:
    - metadados cadastrais + jornada vigente (regime, salario base, valor-hora, multiplicadores, banco)
    - linhas diarias completas (horarios efetivos, metodo, geofence, ajustes, calculos CLT/financeiros)
    - subtotais consolidados por colaborador e lista de justificativas de ajustes
    """
    org = (
        await db.execute(select(Organization).where(Organization.id == organization_id))
    ).scalar_one()

    u_stmt = (
        select(User)
        .where(
            User.organization_id == organization_id,
            User.role.in_([UserRole.FUNCIONARIO, UserRole.ADM]),
        )
        .order_by(User.full_name.asc())
    )
    if user_id is not None:
        u_stmt = u_stmt.where(User.id == user_id)
    users = list((await db.execute(u_stmt)).scalars().all())

    entries_stmt = (
        select(TimeEntry)
        .where(
            TimeEntry.organization_id == organization_id,
            TimeEntry.work_date >= start_date,
            TimeEntry.work_date <= end_date,
        )
        .order_by(TimeEntry.recorded_at_utc.asc(), TimeEntry.nsr.asc())
    )
    if user_id is not None:
        entries_stmt = entries_stmt.where(TimeEntry.user_id == user_id)
    entries = list((await db.execute(entries_stmt)).scalars().all())

    adj_stmt = (
        select(TimeEntryAdjustment)
        .where(
            TimeEntryAdjustment.organization_id == organization_id,
            TimeEntryAdjustment.work_date >= start_date,
            TimeEntryAdjustment.work_date <= end_date,
        )
        .order_by(TimeEntryAdjustment.work_date.asc(), TimeEntryAdjustment.created_at.asc())
    )
    if user_id is not None:
        adj_stmt = adj_stmt.where(TimeEntryAdjustment.user_id == user_id)
    adjs = list((await db.execute(adj_stmt)).scalars().all())

    entries_by_key: dict[tuple[uuid.UUID, date], list[TimeEntry]] = {}
    for e in entries:
        entries_by_key.setdefault((e.user_id, e.work_date), []).append(e)

    adjs_by_key: dict[tuple[uuid.UUID, date], list[TimeEntryAdjustment]] = {}
    for a in adjs:
        adjs_by_key.setdefault((a.user_id, a.work_date), []).append(a)

    sum_stmt = select(DailySummary).where(
        DailySummary.organization_id == organization_id,
        DailySummary.work_date >= start_date,
        DailySummary.work_date <= end_date,
    )
    if user_id is not None:
        sum_stmt = sum_stmt.where(DailySummary.user_id == user_id)
    existing_sums = {
        (s.user_id, s.work_date): s for s in (await db.execute(sum_stmt)).scalars().all()
    }

    today_local = now_local(org.timezone).date()
    # Busca em lote as jornadas vigentes para evitar query N+1 por colaborador
    schedules_by_user = await get_active_schedules_for_org(
        db,
        organization_id=organization_id,
        on_date=min(end_date, today_local),
        user_ids=[u.id for u in users],
        tz_name=org.timezone,
    )
    employee_reports: list[dict] = []

    for u in users:
        sched = schedules_by_user.get(u.id)
        hourly_rate = (
            compute_hourly_rate(
                salary_type=sched.salary_type,
                base_salary_or_rate=Decimal(sched.base_salary_or_rate),
                monthly_hours_divisor=sched.monthly_hours_divisor,
            )
            if sched is not None
            else Decimal("0.00")
        )

        # Em relatorio geral, pula ADMs que nao possuem jornada nem batidas no periodo
        has_any_user_activity = (
            sched is not None
            or any(k[0] == u.id for k in entries_by_key)
            or any(k[0] == u.id for k in adjs_by_key)
        )
        if user_id is None and not has_any_user_activity:
            continue

        day_rows: list[dict] = []
        user_adjustments: list[dict] = []

        cur = start_date
        while cur <= end_date:
            key = (u.id, cur)
            day_entries = entries_by_key.get(key, [])
            day_adjs = adjs_by_key.get(key, [])
            summary = existing_sums.get(key)

            # Garante resumo calculado para dias com movimentacao ou dias passados com jornada
            if summary is None and (day_entries or day_adjs or (sched is not None and cur <= today_local)):
                summary = await recalculate_daily_summary(
                    db,
                    organization_id=organization_id,
                    user_id=u.id,
                    work_date=cur,
                    org_timezone=org.timezone,
                    commit=False,
                )

            if summary is None and not day_entries and not day_adjs:
                cur += timedelta(days=1)
                continue

            # Em relatorio geral, omite dias futuros sem batidas para manter o relatorio limpo
            if cur > today_local and not day_entries and not day_adjs:
                cur += timedelta(days=1)
                continue

            effective = resolve_effective_punches(day_entries, day_adjs, org.timezone)

            methods = sorted({e.auth_method.value for e in day_entries})
            method_label = "/".join(methods) if methods else "-"

            if not day_entries:
                geo_label = "-"
            elif any(e.is_within_geofence is False for e in day_entries):
                geo_label = "FORA"
            elif any(e.is_within_geofence is True for e in day_entries):
                geo_label = "OK"
            else:
                geo_label = "N/A"

            adj_notes = "; ".join(
                f"{a.action.value} ({a.entry_type.value}): {a.reason}" for a in day_adjs
            )
            for a in day_adjs:
                user_adjustments.append(
                    {
                        "work_date": cur,
                        "entry_type": a.entry_type.value,
                        "action": a.action.value,
                        "reason": a.reason,
                    }
                )

            status_val = summary.status.value if summary else DailySummaryStatus.INCOMPLETE.value
            day_rows.append(
                {
                    "work_date": cur,
                    "weekday": WEEKDAY_PT[cur.weekday()],
                    "user_name": u.full_name,
                    "employee_code": u.employee_code or "-",
                    "entrada": _format_punch_time(effective, PunchType.ENTRADA),
                    "saida_intervalo": _format_punch_time(effective, PunchType.SAIDA_INTERVALO),
                    "retorno_intervalo": _format_punch_time(effective, PunchType.RETORNO_INTERVALO),
                    "saida": _format_punch_time(effective, PunchType.SAIDA),
                    "auth_methods": method_label,
                    "geofence": geo_label,
                    "adjusted": bool(day_adjs),
                    "adjustment_notes": adj_notes,
                    "worked_minutes": summary.worked_minutes if summary else 0,
                    "expected_minutes": summary.expected_minutes if summary else 0,
                    "balance_minutes": summary.balance_minutes if summary else 0,
                    "overtime_50_minutes": summary.overtime_50_minutes if summary else 0,
                    "overtime_100_minutes": summary.overtime_100_minutes if summary else 0,
                    "late_minutes": summary.late_minutes if summary else 0,
                    "night_minutes": summary.night_minutes if summary else 0,
                    "estimated_night_premium_amount": (
                        Decimal(summary.estimated_night_premium_amount)
                        if summary
                        else Decimal("0.00")
                    ),
                    "estimated_pay_amount": (
                        Decimal(summary.estimated_pay_amount) if summary else Decimal("0.00")
                    ),
                    "estimated_deduction_amount": (
                        Decimal(summary.estimated_deduction_amount) if summary else Decimal("0.00")
                    ),
                    "status": status_val,
                    "status_pt": STATUS_PT.get(status_val, status_val),
                }
            )
            cur += timedelta(days=1)

        tot_worked = sum(r["worked_minutes"] for r in day_rows)
        tot_expected = sum(r["expected_minutes"] for r in day_rows)
        tot_balance = sum(r["balance_minutes"] for r in day_rows)
        tot_ot50 = sum(r["overtime_50_minutes"] for r in day_rows)
        tot_ot100 = sum(r["overtime_100_minutes"] for r in day_rows)
        tot_late = sum(r["late_minutes"] for r in day_rows)
        tot_night = sum(r["night_minutes"] for r in day_rows)
        tot_night_pay = quantize_money(
            sum((r["estimated_night_premium_amount"] for r in day_rows), Decimal("0.00"))
        )
        tot_pay = quantize_money(sum((r["estimated_pay_amount"] for r in day_rows), Decimal("0.00")))
        tot_ded = quantize_money(
            sum((r["estimated_deduction_amount"] for r in day_rows), Decimal("0.00"))
        )
        worked_days = sum(1 for r in day_rows if r["worked_minutes"] > 0)
        absent_days = sum(1 for r in day_rows if r["status"] == DailySummaryStatus.ABSENT.value)
        incomplete_days = sum(
            1
            for r in day_rows
            if r["status"] == DailySummaryStatus.INCOMPLETE.value and r["work_date"] < today_local
        )
        geo_alerts = sum(1 for r in day_rows if r["geofence"] == "FORA")

        employee_reports.append(
            {
                "user_id": u.id,
                "full_name": u.full_name,
                "email": u.email,
                "employee_code": u.employee_code or "-",
                "salary_type": (
                    "Mensal"
                    if sched and sched.salary_type == SalaryType.MONTHLY
                    else ("Horista" if sched else "Sem jornada")
                ),
                "base_salary": Decimal(sched.base_salary_or_rate) if sched else Decimal("0.00"),
                "monthly_divisor": sched.monthly_hours_divisor if sched else 220,
                "hourly_rate": quantize_money(hourly_rate),
                "ot_mult_weekday": Decimal(sched.overtime_multiplier_weekday) if sched else Decimal("1.50"),
                "ot_mult_holiday": Decimal(sched.overtime_multiplier_holiday) if sched else Decimal("2.00"),
                "time_bank_enabled": bool(sched.time_bank_enabled) if sched else False,
                "tolerance_per_punch": sched.tolerance_minutes_per_punch if sched else 5,
                "tolerance_daily": sched.tolerance_minutes_daily if sched else 10,
                "worked_days": worked_days,
                "absent_days": absent_days,
                "incomplete_days": incomplete_days,
                "geo_alerts": geo_alerts,
                "tot_worked": tot_worked,
                "tot_expected": tot_expected,
                "tot_balance": tot_balance,
                "tot_ot50": tot_ot50,
                "tot_ot100": tot_ot100,
                "tot_late": tot_late,
                "tot_night": tot_night,
                "tot_night_pay": tot_night_pay,
                "tot_pay": tot_pay,
                "tot_ded": tot_ded,
                "net_financial": quantize_money(tot_pay - tot_ded),
                "rows": day_rows,
                "adjustments": user_adjustments,
            }
        )

    await db.commit()
    return org, employee_reports


async def generate_timesheet_csv(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    start_date: date,
    end_date: date,
    user_id: uuid.UUID | None = None,
) -> bytes:
    org, emp_reports = await _collect_timesheet_report(
        db,
        organization_id=organization_id,
        start_date=start_date,
        end_date=end_date,
        user_id=user_id,
    )
    buf = io.StringIO()
    writer = csv.writer(buf, delimiter=";")

    # Bloco 1: Detalhamento diario completo (horarios + parametros + calculos)
    writer.writerow(
        [
            "Data",
            "Dia",
            "Colaborador",
            "Matricula",
            "Regime",
            "Salario Base / Hora (R$)",
            "Valor-Hora (R$)",
            "Banco de Horas",
            "Entrada",
            "Saida Intervalo",
            "Retorno Intervalo",
            "Saida",
            "Metodo",
            "Geofence",
            "Ajustado",
            "Trabalhado",
            "Previsto",
            "Saldo",
            "Extra 50%",
            "Extra 100%",
            "Atraso",
            "Horas Noturnas",
            "Adicional Noturno (R$)",
            "Previsao Pagar Total (R$)",
            "Previsao Desconto (R$)",
            "Status",
            "Justificativas de Ajuste",
        ]
    )
    for emp in emp_reports:
        for r in emp["rows"]:
            writer.writerow(
                [
                    r["work_date"].strftime("%d/%m/%Y"),
                    r["weekday"],
                    emp["full_name"],
                    emp["employee_code"],
                    emp["salary_type"],
                    f"{emp['base_salary']:.2f}",
                    f"{emp['hourly_rate']:.2f}",
                    "SIM" if emp["time_bank_enabled"] else "NAO",
                    r["entrada"],
                    r["saida_intervalo"],
                    r["retorno_intervalo"],
                    r["saida"],
                    r["auth_methods"],
                    r["geofence"],
                    "SIM" if r["adjusted"] else "NAO",
                    _fmt_min(r["worked_minutes"]),
                    _fmt_min(r["expected_minutes"]),
                    _fmt_min(r["balance_minutes"], signed=True),
                    _fmt_min(r["overtime_50_minutes"]),
                    _fmt_min(r["overtime_100_minutes"]),
                    _fmt_min(r["late_minutes"]),
                    _fmt_min(r["night_minutes"]),
                    f"{quantize_money(r['estimated_night_premium_amount']):.2f}",
                    f"{quantize_money(r['estimated_pay_amount']):.2f}",
                    f"{quantize_money(r['estimated_deduction_amount']):.2f}",
                    r["status"],
                    r["adjustment_notes"],
                ]
            )

    # Bloco 2: Resumo consolidado por colaborador + Totais Gerais
    writer.writerow([])
    writer.writerow(
        [
            f"RESUMO CONSOLIDADO - {org.name} ({start_date.strftime('%d/%m/%Y')} a {end_date.strftime('%d/%m/%Y')})"
        ]
    )
    writer.writerow(
        [
            "Colaborador",
            "Matricula",
            "Regime",
            "Valor-Hora (R$)",
            "Banco de Horas",
            "Dias Trab.",
            "Faltas",
            "Pendencias",
            "Alertas GPS",
            "Total Trabalhado",
            "Total Previsto",
            "Saldo Banco",
            "Total Extra 50%",
            "Total Extra 100%",
            "Total Atrasos",
            "Prev. Pagar (R$)",
            "Prev. Desconto (R$)",
            "Saldo Financeiro (R$)",
        ]
    )
    for emp in emp_reports:
        writer.writerow(
            [
                emp["full_name"],
                emp["employee_code"],
                emp["salary_type"],
                f"{emp['hourly_rate']:.2f}",
                "SIM" if emp["time_bank_enabled"] else "NAO",
                emp["worked_days"],
                emp["absent_days"],
                emp["incomplete_days"],
                emp["geo_alerts"],
                _fmt_min(emp["tot_worked"]),
                _fmt_min(emp["tot_expected"]),
                _fmt_min(emp["tot_balance"], signed=True),
                _fmt_min(emp["tot_ot50"]),
                _fmt_min(emp["tot_ot100"]),
                _fmt_min(emp["tot_late"]),
                f"{emp['tot_pay']:.2f}",
                f"{emp['tot_ded']:.2f}",
                f"{emp['net_financial']:.2f}",
            ]
        )

    if len(emp_reports) > 1:
        g_worked = sum(e["tot_worked"] for e in emp_reports)
        g_expected = sum(e["tot_expected"] for e in emp_reports)
        g_balance = sum(e["tot_balance"] for e in emp_reports)
        g_ot50 = sum(e["tot_ot50"] for e in emp_reports)
        g_ot100 = sum(e["tot_ot100"] for e in emp_reports)
        g_late = sum(e["tot_late"] for e in emp_reports)
        g_pay = quantize_money(sum((e["tot_pay"] for e in emp_reports), Decimal("0.00")))
        g_ded = quantize_money(sum((e["tot_ded"] for e in emp_reports), Decimal("0.00")))
        writer.writerow(
            [
                "TOTAL GERAL DA EMPRESA",
                f"{len(emp_reports)} colab.",
                "-",
                "-",
                "-",
                sum(e["worked_days"] for e in emp_reports),
                sum(e["absent_days"] for e in emp_reports),
                sum(e["incomplete_days"] for e in emp_reports),
                sum(e["geo_alerts"] for e in emp_reports),
                _fmt_min(g_worked),
                _fmt_min(g_expected),
                _fmt_min(g_balance, signed=True),
                _fmt_min(g_ot50),
                _fmt_min(g_ot100),
                _fmt_min(g_late),
                f"{g_pay:.2f}",
                f"{g_ded:.2f}",
                f"{quantize_money(g_pay - g_ded):.2f}",
            ]
        )

    # UTF-8 BOM para abrir com acentuacao correta no Excel
    return ("\ufeff" + buf.getvalue()).encode("utf-8")


class _TimesheetPDF(FPDF):
    def __init__(self, org_name: str, org_doc: str, period_label: str, issued_label: str) -> None:
        super().__init__(orientation="L", unit="mm", format="A4")
        self._org_name = _safe_latin1(org_name)
        self._org_doc = _safe_latin1(org_doc)
        self._period_label = _safe_latin1(period_label)
        self._issued_label = _safe_latin1(issued_label)
        self.set_auto_page_break(auto=True, margin=14)
        self.alias_nb_pages()

    def header(self) -> None:
        self.set_font("Helvetica", "B", 12)
        self.set_text_color(15, 23, 42)
        self.cell(
            0,
            6,
            f"Relatorio Completo de Ponto e Calculos - {self._org_name}",
            new_x="LMARGIN",
            new_y="NEXT",
        )
        self.set_font("Helvetica", "", 8)
        self.set_text_color(71, 85, 105)
        self.cell(
            0,
            4.5,
            f"CNPJ/Doc: {self._org_doc}  |  Periodo: {self._period_label}  |  Emitido em: {self._issued_label}",
            new_x="LMARGIN",
            new_y="NEXT",
        )
        self.ln(2)

    def footer(self) -> None:
        self.set_y(-11)
        self.set_font("Helvetica", "I", 7)
        self.set_text_color(100, 116, 139)
        self.cell(
            230,
            5,
            "Documento gerado eletronicamente. Batidas originais em time_entries sao imutaveis e protegidas por NSR + SHA-256.",
        )
        self.cell(0, 5, f"Pagina {self.page_no()}/{{nb}}", align="R")


def _draw_table_header(pdf: FPDF, columns: list[tuple[str, int]]) -> None:
    pdf.set_font("Helvetica", "B", 7.5)
    pdf.set_fill_color(30, 41, 59)
    pdf.set_text_color(255, 255, 255)
    for label, width in columns:
        pdf.cell(width, 6, _safe_latin1(label), border=1, align="C", fill=True)
    pdf.ln()
    pdf.set_text_color(15, 23, 42)
    pdf.set_font("Helvetica", "", 7.5)


async def generate_timesheet_pdf(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    start_date: date,
    end_date: date,
    user_id: uuid.UUID | None = None,
) -> bytes:
    org, emp_reports = await _collect_timesheet_report(
        db,
        organization_id=organization_id,
        start_date=start_date,
        end_date=end_date,
        user_id=user_id,
    )

    period_label = f"{start_date.strftime('%d/%m/%Y')} a {end_date.strftime('%d/%m/%Y')}"
    issued = now_local(org.timezone).strftime("%d/%m/%Y %H:%M:%S")
    pdf = _TimesheetPDF(org.name, org.cnpj_or_doc, period_label, issued)

    # 1) Pagina de Resumo Geral (quando ha mais de 1 colaborador ou relatorio geral)
    if user_id is None:
        pdf.add_page()
        pdf.set_font("Helvetica", "B", 10)
        pdf.set_text_color(30, 58, 138)
        pdf.cell(
            0,
            6,
            _safe_latin1(f"1. Resumo Geral Consolidado ({len(emp_reports)} colaborador(es))"),
            new_x="LMARGIN",
            new_y="NEXT",
        )
        pdf.ln(1)

        summary_cols = [
            ("Colaborador", 54),
            ("Mat.", 15),
            ("Regime", 16),
            ("R$/h", 17),
            ("Banco?", 13),
            ("Trab.", 15),
            ("Prev.", 15),
            ("Saldo", 16),
            ("HE 50%", 14),
            ("HE 100%", 15),
            ("Atraso", 15),
            ("Faltas", 12),
            ("Pagar", 20),
            ("Desconto", 20),
            ("Liquido", 20),
        ]
        _draw_table_header(pdf, summary_cols)

        if not emp_reports:
            pdf.cell(
                sum(w for _, w in summary_cols),
                8,
                "Nenhum colaborador com registros no periodo.",
                border=1,
                align="C",
            )
            pdf.ln()
        else:
            for idx, emp in enumerate(emp_reports):
                fill = idx % 2 == 1
                pdf.set_fill_color(248, 250, 252)
                vals = [
                    emp["full_name"][:30],
                    emp["employee_code"][:8],
                    emp["salary_type"][:8],
                    _fmt_brl(emp["hourly_rate"]),
                    "Sim" if emp["time_bank_enabled"] else "Nao",
                    _fmt_min(emp["tot_worked"]),
                    _fmt_min(emp["tot_expected"]),
                    _fmt_min(emp["tot_balance"], signed=True),
                    _fmt_min(emp["tot_ot50"]),
                    _fmt_min(emp["tot_ot100"]),
                    _fmt_min(emp["tot_late"]),
                    str(emp["absent_days"]),
                    _fmt_brl(emp["tot_pay"]),
                    _fmt_brl(emp["tot_ded"]),
                    _fmt_brl(emp["net_financial"]),
                ]
                for col_i, ((_, w), val) in enumerate(zip(summary_cols, vals)):
                    align = "L" if col_i == 0 else "C"
                    pdf.cell(w, 5.5, _safe_latin1(val), border=1, align=align, fill=fill)
                pdf.ln()

            # Linha de Totais da Empresa
            g_worked = sum(e["tot_worked"] for e in emp_reports)
            g_expected = sum(e["tot_expected"] for e in emp_reports)
            g_balance = sum(e["tot_balance"] for e in emp_reports)
            g_ot50 = sum(e["tot_ot50"] for e in emp_reports)
            g_ot100 = sum(e["tot_ot100"] for e in emp_reports)
            g_late = sum(e["tot_late"] for e in emp_reports)
            g_absent = sum(e["absent_days"] for e in emp_reports)
            g_pay = quantize_money(sum((e["tot_pay"] for e in emp_reports), Decimal("0.00")))
            g_ded = quantize_money(sum((e["tot_ded"] for e in emp_reports), Decimal("0.00")))
            g_net = quantize_money(g_pay - g_ded)

            pdf.set_font("Helvetica", "B", 7.5)
            pdf.set_fill_color(224, 231, 255)
            tot_vals = [
                "TOTAL GERAL DA EMPRESA",
                f"{len(emp_reports)}",
                "-",
                "-",
                "-",
                _fmt_min(g_worked),
                _fmt_min(g_expected),
                _fmt_min(g_balance, signed=True),
                _fmt_min(g_ot50),
                _fmt_min(g_ot100),
                _fmt_min(g_late),
                str(g_absent),
                _fmt_brl(g_pay),
                _fmt_brl(g_ded),
                _fmt_brl(g_net),
            ]
            for col_i, ((_, w), val) in enumerate(zip(summary_cols, tot_vals)):
                align = "L" if col_i == 0 else "C"
                pdf.cell(w, 6, _safe_latin1(val), border=1, align=align, fill=True)
            pdf.ln()

    # 2) Secao detalhada por colaborador (espelho completo de horarios + calculos)
    detail_cols = [
        ("Data", 19),
        ("Dia", 11),
        ("Entrada", 15),
        ("S. Int.", 15),
        ("R. Int.", 15),
        ("Saida", 15),
        ("Metodo", 17),
        ("GPS", 11),
        ("Aj.", 8),
        ("Trab.", 15),
        ("Prev.", 15),
        ("Saldo", 16),
        ("HE 50%", 14),
        ("HE 100%", 15),
        ("Atraso", 14),
        ("Pagar", 20),
        ("Desconto", 20),
        ("Status", 22),
    ]

    if not emp_reports and user_id is not None:
        pdf.add_page()
        pdf.set_font("Helvetica", "", 10)
        pdf.cell(0, 8, "Colaborador ou registros nao encontrados no periodo selecionado.", new_x="LMARGIN", new_y="NEXT")

    for emp in emp_reports:
        pdf.add_page()

        # Ficha do Colaborador + Parametros de Calculo
        pdf.set_fill_color(241, 245, 249)
        pdf.set_font("Helvetica", "B", 10)
        pdf.set_text_color(15, 23, 42)
        pdf.cell(
            0,
            6.5,
            _safe_latin1(
                f"Colaborador: {emp['full_name']}  |  Matricula: {emp['employee_code']}  |  E-mail: {emp['email']}"
            ),
            border="LTR",
            fill=True,
            new_x="LMARGIN",
            new_y="NEXT",
        )
        pdf.set_font("Helvetica", "", 8)
        pdf.set_text_color(51, 65, 85)
        regime_detail = (
            f"Mensal ({_fmt_brl(emp['base_salary'])} / {emp['monthly_divisor']}h = {_fmt_brl(emp['hourly_rate'])}/h)"
            if emp["salary_type"] == "Mensal"
            else (
                f"Horista ({_fmt_brl(emp['hourly_rate'])}/h)"
                if emp["salary_type"] == "Horista"
                else "Sem jornada cadastrada"
            )
        )
        pdf.cell(
            0,
            5.5,
            _safe_latin1(
                f"Regime: {regime_detail}  |  HE Util: {emp['ot_mult_weekday']}x  |  HE Dom/Fer: {emp['ot_mult_holiday']}x  |  "
                f"Banco de Horas: {'Ativo' if emp['time_bank_enabled'] else 'Desativado'}  |  "
                f"Tolerancia CLT: {emp['tolerance_per_punch']}m/batida, {emp['tolerance_daily']}m/dia"
            ),
            border="LR",
            fill=True,
            new_x="LMARGIN",
            new_y="NEXT",
        )
        pdf.set_font("Helvetica", "B", 8)
        pdf.set_text_color(30, 58, 138)
        pdf.cell(
            0,
            6,
            _safe_latin1(
                f"Totais do Periodo -> Trab.: {_fmt_min(emp['tot_worked'])}  |  Prev.: {_fmt_min(emp['tot_expected'])}  |  "
                f"Saldo: {_fmt_min(emp['tot_balance'], True)}  |  HE 50%: {_fmt_min(emp['tot_ot50'])}  |  "
                f"HE 100%: {_fmt_min(emp['tot_ot100'])}  |  Noturno: {_fmt_min(emp['tot_night'])} ({_fmt_brl(emp['tot_night_pay'])})  |  "
                f"Atrasos: {_fmt_min(emp['tot_late'])}  |  Faltas: {emp['absent_days']}  |  Pagar: {_fmt_brl(emp['tot_pay'])}  |  Desc.: {_fmt_brl(emp['tot_ded'])}"
            ),
            border="LBR",
            fill=True,
            new_x="LMARGIN",
            new_y="NEXT",
        )
        pdf.ln(2.5)

        _draw_table_header(pdf, detail_cols)
        if not emp["rows"]:
            pdf.cell(
                sum(w for _, w in detail_cols),
                7,
                "Sem registros no periodo selecionado.",
                border=1,
                align="C",
            )
            pdf.ln()
        else:
            for idx, r in enumerate(emp["rows"]):
                if pdf.get_y() > 182:
                    pdf.add_page()
                    _draw_table_header(pdf, detail_cols)
                fill = idx % 2 == 1
                pdf.set_fill_color(248, 250, 252)
                vals = [
                    r["work_date"].strftime("%d/%m/%Y"),
                    r["weekday"],
                    r["entrada"],
                    r["saida_intervalo"],
                    r["retorno_intervalo"],
                    r["saida"],
                    r["auth_methods"][:10],
                    r["geofence"],
                    "S" if r["adjusted"] else "-",
                    _fmt_min(r["worked_minutes"]),
                    _fmt_min(r["expected_minutes"]),
                    _fmt_min(r["balance_minutes"], signed=True),
                    _fmt_min(r["overtime_50_minutes"]),
                    _fmt_min(r["overtime_100_minutes"]),
                    _fmt_min(r["late_minutes"]),
                    _fmt_brl(r["estimated_pay_amount"]),
                    _fmt_brl(r["estimated_deduction_amount"]),
                    r["status_pt"],
                ]
                for (_, w), val in zip(detail_cols, vals):
                    pdf.cell(w, 5.2, _safe_latin1(val), border=1, align="C", fill=fill)
                pdf.ln()

        # Bloco de justificativas de ajustes aplicados (quando houver)
        if emp["adjustments"]:
            pdf.ln(2.5)
            pdf.set_font("Helvetica", "B", 8)
            pdf.set_text_color(30, 41, 59)
            pdf.cell(0, 5, "Ajustes Manuais Auditados no Periodo:", new_x="LMARGIN", new_y="NEXT")
            pdf.set_font("Helvetica", "", 7.5)
            pdf.set_text_color(51, 65, 85)
            for adj in emp["adjustments"]:
                line = (
                    f"- {adj['work_date'].strftime('%d/%m/%Y')} [{adj['action']} / {adj['entry_type']}]: "
                    f"{adj['reason']}"
                )
                pdf.set_x(pdf.l_margin)
                pdf.multi_cell(0, 4.5, _safe_latin1(line), new_x="LMARGIN", new_y="NEXT")

    return bytes(pdf.output())
