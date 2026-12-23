import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  Building2,
  ClipboardList,
  Database,
  Plus,
  ShieldAlert,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { api, ApiError } from '../../api/client';
import type { Organization } from '../../api/types';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { Skeleton } from '../../components/ui/Skeleton';
import { toast } from '../../store/toastStore';

export function MasterPage() {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [cnpj, setCnpj] = useState('');
  const [selectedOrg, setSelectedOrg] = useState<Organization | null>(null);
  const [orgToToggle, setOrgToToggle] = useState<Organization | null>(null);
  const [admName, setAdmName] = useState('');
  const [admEmail, setAdmEmail] = useState('');
  const [admPass, setAdmPass] = useState('');
  const [admPin, setAdmPin] = useState('');

  const orgsQuery = useQuery({ queryKey: ['master-orgs'], queryFn: api.listOrganizations });
  const metricsQuery = useQuery({ queryKey: ['master-metrics'], queryFn: api.getMasterMetrics });

  const createOrgMut = useMutation({
    mutationFn: () => api.createOrganization({ name: name.trim(), cnpj_or_doc: cnpj.trim() }),
    onSuccess: (created) => {
      setName('');
      setCnpj('');
      toast.success('Organização criada', `${created.name} foi provisionada com sucesso.`);
      queryClient.invalidateQueries({ queryKey: ['master-orgs'] });
      queryClient.invalidateQueries({ queryKey: ['master-metrics'] });
    },
    onError: (e) =>
      toast.error('Erro ao criar organização', e instanceof ApiError ? e.message : 'Falha na requisição.'),
  });

  const toggleOrgMut = useMutation({
    mutationFn: (org: Organization) =>
      api.updateOrganizationMaster(org.id, { is_active: !org.is_active }),
    onSuccess: (updated) => {
      setOrgToToggle(null);
      toast.success(
        updated.is_active ? 'Organização reativada' : 'Organização suspensa',
        updated.name
      );
      queryClient.invalidateQueries({ queryKey: ['master-orgs'] });
      queryClient.invalidateQueries({ queryKey: ['master-metrics'] });
    },
    onError: (e) =>
      toast.error('Falha ao atualizar status', e instanceof ApiError ? e.message : 'Tente novamente.'),
  });

  const createAdmMut = useMutation({
    mutationFn: () => {
      if (!selectedOrg) throw new Error('Selecione uma organização');
      return api.createOrgAdmin(selectedOrg.id, {
        full_name: admName.trim(),
        email: admEmail.trim(),
        password: admPass,
        pin: admPin || undefined,
      });
    },
    onSuccess: () => {
      const orgName = selectedOrg?.name;
      setAdmName('');
      setAdmEmail('');
      setAdmPass('');
      setAdmPin('');
      setSelectedOrg(null);
      toast.success('Administrador criado', `Novo ADM vinculado à ${orgName}.`);
      queryClient.invalidateQueries({ queryKey: ['master-metrics'] });
    },
    onError: (e) =>
      toast.error('Erro ao criar administrador', e instanceof ApiError ? e.message : 'Verifique os dados.'),
  });

  const handleCreateOrg = (e: FormEvent) => {
    e.preventDefault();
    createOrgMut.mutate();
  };

  return (
    <div className="space-y-6">
      <div>
        <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-blue-600">
          Superadministração Multi-Tenant
        </p>
        <h1 className="mt-0.5 text-2xl font-bold tracking-tight text-slate-950">
          Organizações & Infraestrutura
        </h1>
        <p className="mt-1 text-sm text-slate-500">
          Provisione empresas isoladas, crie administradores iniciais e acompanhe a saúde do ambiente.
        </p>
      </div>

      {/* KPIs */}
      {metricsQuery.isLoading ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div key={idx} className="surface-card rounded-2xl p-4 space-y-2">
              <Skeleton className="h-3 w-20" />
              <Skeleton className="h-7 w-16" />
            </div>
          ))}
        </div>
      ) : (
        metricsQuery.data && (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            <MetricTile
              label="Banco de Dados"
              value={metricsQuery.data.database_status.toUpperCase()}
              icon={<Activity className="h-4 w-4 text-emerald-600" />}
              valueClass="text-emerald-700"
            />
            <MetricTile
              label="Organizações"
              value={`${metricsQuery.data.active_organizations}/${metricsQuery.data.total_organizations}`}
              icon={<Building2 className="h-4 w-4 text-blue-600" />}
            />
            <MetricTile
              label="Usuários"
              value={String(metricsQuery.data.total_users)}
              icon={<Users className="h-4 w-4 text-slate-500" />}
            />
            <MetricTile
              label="Batidas (NSR)"
              value={String(metricsQuery.data.total_time_entries)}
              icon={<Database className="h-4 w-4 text-slate-500" />}
            />
            <MetricTile
              label="Ajustes"
              value={String(metricsQuery.data.total_adjustments)}
              icon={<ClipboardList className="h-4 w-4 text-slate-500" />}
            />
            <MetricTile
              label="Alertas 24h"
              value={String(metricsQuery.data.recent_security_alerts)}
              icon={<ShieldAlert className="h-4 w-4 text-amber-600" />}
              valueClass={
                metricsQuery.data.recent_security_alerts > 0 ? 'text-amber-700' : 'text-slate-900'
              }
            />
          </div>
        )
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <form
          onSubmit={handleCreateOrg}
          className="lg:col-span-4 surface-card rounded-2xl p-5 space-y-4 h-fit"
        >
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
              <Building2 className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Nova Organização</h2>
              <p className="text-xs text-slate-500">Criação com isolamento completo</p>
            </div>
          </div>

          <div className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Razão social / Nome
              </label>
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Ex.: Empresa Modelo LTDA"
                className="input-clean"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                CNPJ ou Documento
              </label>
              <input
                required
                value={cnpj}
                onChange={(e) => setCnpj(e.target.value)}
                placeholder="00.000.000/0001-00"
                className="input-clean font-mono"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={createOrgMut.isPending}
            className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-blue-600 py-2.5 text-sm font-semibold text-white shadow-xs hover:bg-blue-700 active:scale-[0.98] disabled:opacity-50 transition cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            {createOrgMut.isPending ? 'Criando...' : 'Criar Organização'}
          </button>
        </form>

        <div className="lg:col-span-8 space-y-4">
          <div className="surface-card rounded-2xl overflow-hidden">
            <div className="border-b border-slate-100 px-5 py-4 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900">
                Organizações Cadastradas ({orgsQuery.data?.length ?? 0})
              </h2>
            </div>

            {orgsQuery.isLoading ? (
              <div className="p-5 space-y-3">
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {(orgsQuery.data ?? []).map((org) => (
                  <div
                    key={org.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 hover:bg-slate-50/70 transition-colors"
                  >
                    <div>
                      <p className="text-sm font-semibold text-slate-900">{org.name}</p>
                      <p className="text-xs text-slate-500 font-mono">
                        {org.cnpj_or_doc} • <span className="font-sans">{org.timezone}</span>
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ${
                          org.is_active
                            ? 'bg-emerald-50 text-emerald-700 ring-emerald-600/20'
                            : 'bg-rose-50 text-rose-700 ring-rose-600/20'
                        }`}
                      >
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            org.is_active ? 'bg-emerald-500' : 'bg-rose-500'
                          }`}
                        />
                        {org.is_active ? 'Ativa' : 'Suspensa'}
                      </span>
                      <button
                        type="button"
                        onClick={() => setSelectedOrg(org)}
                        className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50/70 px-2.5 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-100 transition cursor-pointer"
                      >
                        <UserPlus className="h-3.5 w-3.5" />
                        Criar ADM
                      </button>
                      <button
                        type="button"
                        onClick={() => setOrgToToggle(org)}
                        className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 transition cursor-pointer"
                      >
                        {org.is_active ? 'Suspender' : 'Reativar'}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {selectedOrg && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                createAdmMut.mutate();
              }}
              className="surface-card rounded-2xl border-blue-200 p-5 space-y-4 animate-fade-up"
            >
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Novo Administrador — {selectedOrg.name}
                  </h3>
                  <p className="text-xs text-slate-500">
                    Este usuário terá permissão de gestão completa da empresa.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedOrg(null)}
                  className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  required
                  value={admName}
                  onChange={(e) => setAdmName(e.target.value)}
                  placeholder="Nome completo"
                  className="input-clean"
                />
                <input
                  required
                  type="email"
                  value={admEmail}
                  onChange={(e) => setAdmEmail(e.target.value)}
                  placeholder="E-mail"
                  className="input-clean"
                />
                <input
                  required
                  type="password"
                  minLength={8}
                  value={admPass}
                  onChange={(e) => setAdmPass(e.target.value)}
                  placeholder="Senha (mín. 8 chars)"
                  className="input-clean"
                />
                <input
                  value={admPin}
                  maxLength={6}
                  onChange={(e) => setAdmPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="PIN opcional (6 dígitos)"
                  className="input-clean font-mono"
                />
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  disabled={createAdmMut.isPending}
                  className="rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 active:scale-[0.98] disabled:opacity-50 transition cursor-pointer"
                >
                  {createAdmMut.isPending ? 'Criando...' : 'Criar Administrador'}
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedOrg(null)}
                  className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  Cancelar
                </button>
              </div>
            </form>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(orgToToggle)}
        title={orgToToggle?.is_active ? 'Suspender organização?' : 'Reativar organização?'}
        description={
          orgToToggle?.is_active
            ? `Os colaboradores e administradores de ${orgToToggle.name} perderão acesso temporariamente até reativação.`
            : `O acesso de ${orgToToggle?.name} será restaurado imediatamente.`
        }
        confirmLabel={orgToToggle?.is_active ? 'Suspender' : 'Reativar'}
        tone={orgToToggle?.is_active ? 'warning' : 'primary'}
        busy={toggleOrgMut.isPending}
        onCancel={() => setOrgToToggle(null)}
        onConfirm={() => orgToToggle && toggleOrgMut.mutate(orgToToggle)}
      />
    </div>
  );
}

function MetricTile({
  label,
  value,
  icon,
  valueClass = 'text-slate-950',
}: {
  label: string;
  value: string;
  icon: React.ReactNode;
  valueClass?: string;
}) {
  return (
    <div className="surface-card rounded-2xl p-4">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-slate-500">{label}</span>
        {icon}
      </div>
      <p className={`mt-2 text-xl font-bold tracking-tight tabular-nums ${valueClass}`}>{value}</p>
    </div>
  );
}
