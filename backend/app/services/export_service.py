import csv
import io
import uuid
from datetime import date, timedelta
from decimal import Decimal

from fpdf import FPDF
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.timezone import now_local
from app.models.enums import PunchType, UserRole
from app.models.organization import Organization
from app.models.punch import DailySummary, TimeEntry, TimeEntryAdjustment
from app.models.user import User
from app.services.calculation_service import (
    quantize_money,
    recalculate_daily_summary,
    resolve_effective_punches,
)


def _fmt_min(total: int, signed: bool = False) -> str:
    sign = "-" if total < 0 else ("+" if signed and total > 0 else "")
    a = abs(total)
    return f"{sign}{a // 60:02d}:{a % 60:02d}"


def _fmt_brl(val: Decimal) -> str:
    return f"R$ {quantize_money(val):.2f}".replace(".", ",")


def _safe_latin1(text: str) -> str:
    return text.encode("latin-1", "replace").decode("latin-1")


async def _collect_timesheet_rows(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    start_date: date,
    end_date: date,
    user_id: uuid.UUID | None = None,
) -> tuple[Organization, list[dict]]:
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

    entries_stmt = select(TimeEntry).where(
        TimeEntry.organization_id == organization_id,
        TimeEntry.work_date >= start_date,
        TimeEntry.work_date <= end_date,
    )
    if user_id is not None:
        entries_stmt = entries_stmt.where(TimeEntry.user_id == user_id)
    entries = list((await db.execute(entries_stmt)).scalars().all())

    adj_stmt = select(TimeEntryAdjustment).where(
        TimeEntryAdjustment.organization_id == organization_id,
        TimeEntryAdjustment.work_date >= start_date,
        TimeEntryAdjustment.work_date <= end_date,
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

    # Garante resumos atualizados para dias com movimentacao ou dentro do intervalo consultado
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

    rows: list[dict] = []
    for u in users:
        cur = start_date
        while cur <= end_date:
            key = (u.id, cur)
            day_entries = entries_by_key.get(key, [])
            day_adjs = adjs_by_key.get(key, [])
            summary = existing_sums.get(key)
            if summary is None and (day_entries or day_adjs):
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

            effective = resolve_effective_punches(day_entries, day_adjs, org.timezone)
            fmt_t = lambda pt: effective[pt].strftime("%H:%M") if pt in effective else "--:--"

            rows.append(
                {
                    "work_date": cur,
                    "user_name": u.full_name,
                    "employee_code": u.employee_code or "-",
                    "entrada": fmt_t(PunchType.ENTRADA),
                    "saida_intervalo": fmt_t(PunchType.SAIDA_INTERVALO),
                    "retorno_intervalo": fmt_t(PunchType.RETORNO_INTERVALO),
                    "saida": fmt_t(PunchType.SAIDA),
                    "adjusted": bool(day_adjs),
                    "worked_minutes": summary.worked_minutes if summary else 0,
                    "expected_minutes": summary.expected_minutes if summary else 0,
                    "balance_minutes": summary.balance_minutes if summary else 0,
                    "overtime_50_minutes": summary.overtime_50_minutes if summary else 0,
                    "overtime_100_minutes": summary.overtime_100_minutes if summary else 0,
                    "late_minutes": summary.late_minutes if summary else 0,
                    "estimated_pay_amount": (
                        Decimal(summary.estimated_pay_amount) if summary else Decimal("0.00")
                    ),
                    "estimated_deduction_amount": (
                        Decimal(summary.estimated_deduction_amount) if summary else Decimal("0.00")
                    ),
                    "status": summary.status.value if summary else "INCOMPLETE",
                }
            )
            cur += timedelta(days=1)

    await db.commit()
    return org, rows


async def generate_timesheet_csv(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    start_date: date,
    end_date: date,
    user_id: uuid.UUID | None = None,
) -> bytes:
    _, rows = await _collect_timesheet_rows(
        db,
        organization_id=organization_id,
        start_date=start_date,
        end_date=end_date,
        user_id=user_id,
    )
    buf = io.StringIO()
    writer = csv.writer(buf, delimiter=";")
    writer.writerow(
        [
            "Data",
            "Colaborador",
            "Matricula",
            "Entrada",
            "Saida Intervalo",
            "Retorno Intervalo",
            "Saida",
            "Ajustado",
            "Trabalhado",
            "Previsto",
            "Saldo",
            "Extra 50%",
            "Extra 100%",
            "Atraso",
            "Previsao Pagar (R$)",
            "Previsao Desconto (R$)",
            "Status",
        ]
    )
    for r in rows:
        writer.writerow(
            [
                r["work_date"].strftime("%d/%m/%Y"),
                r["user_name"],
                r["employee_code"],
                r["entrada"],
                r["saida_intervalo"],
                r["retorno_intervalo"],
                r["saida"],
                "SIM" if r["adjusted"] else "NAO",
                _fmt_min(r["worked_minutes"]),
                _fmt_min(r["expected_minutes"]),
                _fmt_min(r["balance_minutes"], signed=True),
                _fmt_min(r["overtime_50_minutes"]),
                _fmt_min(r["overtime_100_minutes"]),
                _fmt_min(r["late_minutes"]),
                f"{quantize_money(r['estimated_pay_amount']):.2f}",
                f"{quantize_money(r['estimated_deduction_amount']):.2f}",
                r["status"],
            ]
        )
    # UTF-8 BOM para abrir com acentuacao correta no Excel
    return ("\ufeff" + buf.getvalue()).encode("utf-8")


async def generate_timesheet_pdf(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    start_date: date,
    end_date: date,
    user_id: uuid.UUID | None = None,
) -> bytes:
    org, rows = await _collect_timesheet_rows(
        db,
        organization_id=organization_id,
        start_date=start_date,
        end_date=end_date,
        user_id=user_id,
    )

    pdf = FPDF(orientation="L", unit="mm", format="A4")
    pdf.set_auto_page_break(auto=True, margin=12)
    pdf.add_page()

    # Cabecalho
    pdf.set_font("Helvetica", "B", 14)
    pdf.cell(0, 8, _safe_latin1(f"Espelho de Ponto Eletronico - {org.name}"), new_x="LMARGIN", new_y="NEXT")
    pdf.set_font("Helvetica", "", 9)
    issued = now_local(org.timezone).strftime("%d/%m/%Y %H:%M:%S")
    pdf.cell(
        0,
        5,
        _safe_latin1(
            f"CNPJ/Doc: {org.cnpj_or_doc}  |  Periodo: {start_date.strftime('%d/%m/%Y')} a {end_date.strftime('%d/%m/%Y')}  |  Fuso: {org.timezone}  |  Emitido em: {issued}"
        ),
        new_x="LMARGIN",
        new_y="NEXT",
    )
    pdf.ln(3)

    # Resumo consolidado
    tot_worked = sum(r["worked_minutes"] for r in rows)
    tot_balance = sum(r["balance_minutes"] for r in rows)
    tot_ot50 = sum(r["overtime_50_minutes"] for r in rows)
    tot_ot100 = sum(r["overtime_100_minutes"] for r in rows)
    tot_late = sum(r["late_minutes"] for r in rows)
    tot_pay = quantize_money(sum((r["estimated_pay_amount"] for r in rows), Decimal("0.00")))
    tot_ded = quantize_money(sum((r["estimated_deduction_amount"] for r in rows), Decimal("0.00")))

    pdf.set_fill_color(241, 245, 249)
    pdf.set_font("Helvetica", "B", 9)
    pdf.cell(
        0,
        7,
        _safe_latin1(
            f"Totais -> Trabalhado: {_fmt_min(tot_worked)}  |  Saldo Banco: {_fmt_min(tot_balance, True)}  |  "
            f"Extra 50%: {_fmt_min(tot_ot50)}  |  Extra 100%: {_fmt_min(tot_ot100)}  |  "
            f"Atrasos: {_fmt_min(tot_late)}  |  Prev. Pagar: {_fmt_brl(tot_pay)}  |  Prev. Desconto: {_fmt_brl(tot_ded)}"
        ),
        border=1,
        fill=True,
        new_x="LMARGIN",
        new_y="NEXT",
    )
    pdf.ln(3)

    # Tabela
    headers = [
        ("Data", 20),
        ("Colaborador", 50),
        ("Mat.", 16),
        ("Ent.", 15),
        ("S.Int", 15),
        ("R.Int", 15),
        ("Saida", 15),
        ("Aj.", 10),
        ("Trab.", 16),
        ("Saldo", 16),
        ("HE50", 15),
        ("HE100", 15),
        ("Atraso", 15),
        ("Pagar", 22),
        ("Desc.", 22),
    ]
    pdf.set_font("Helvetica", "B", 8)
    pdf.set_fill_color(30, 41, 59)
    pdf.set_text_color(255, 255, 255)
    for label, width in headers:
        pdf.cell(width, 6, label, border=1, align="C", fill=True)
    pdf.ln()

    pdf.set_text_color(15, 23, 42)
    pdf.set_font("Helvetica", "", 8)
    if not rows:
        pdf.cell(sum(w for _, w in headers), 8, "Nenhum registro encontrado no periodo selecionado.", border=1, align="C")
        pdf.ln()
    else:
        for r in rows:
            vals = [
                r["work_date"].strftime("%d/%m/%Y"),
                _safe_latin1(r["user_name"][:28]),
                _safe_latin1(r["employee_code"][:8]),
                r["entrada"],
                r["saida_intervalo"],
                r["retorno_intervalo"],
                r["saida"],
                "S" if r["adjusted"] else "-",
                _fmt_min(r["worked_minutes"]),
                _fmt_min(r["balance_minutes"], signed=True),
                _fmt_min(r["overtime_50_minutes"]),
                _fmt_min(r["overtime_100_minutes"]),
                _fmt_min(r["late_minutes"]),
                _fmt_brl(r["estimated_pay_amount"]),
                _fmt_brl(r["estimated_deduction_amount"]),
            ]
            for (_, width), val in zip(headers, vals):
                pdf.cell(width, 5.5, val, border=1, align="C")
            pdf.ln()

    pdf.ln(3)
    pdf.set_font("Helvetica", "I", 7)
    pdf.set_text_color(100, 116, 139)
    pdf.cell(
        0,
        4,
        "Documento gerado eletronicamente. Registros originais de time_entries sao imutaveis e protegidos por cadeia SHA-256 + NSR.",
    )
    return bytes(pdf.output())
