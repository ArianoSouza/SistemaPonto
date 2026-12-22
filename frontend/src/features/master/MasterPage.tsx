import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, Building2, Plus, ShieldAlert, UserPlus } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { api, ApiError } from '../../api/client';
import type { Organization } from '../../api/types';

export function MasterPage() {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [cnpj, setCnpj] = useState('');
  const [selectedOrg, setSelectedOrg] = useState<Organization | null>(null);
  const [admName, setAdmName] = useState('');
  const [admEmail, setAdmEmail] = useState('');
  const [admPass, setAdmPass] = useState('');
  const [admPin, setAdmPin] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const orgsQuery = useQuery({ queryKey: ['master-orgs'], queryFn: api.listOrganizations });
  const metricsQuery = useQuery({ queryKey: ['master-metrics'], queryFn: api.getMasterMetrics });

  const createOrgMut = useMutation({
    mutationFn: () => api.createOrganization({ name, cnpj_or_doc: cnpj }),
    onSuccess: () => {
      setName('');
      setCnpj('');
      setErr(null);
      setMsg('Organização criada com sucesso!');
      queryClient.invalidateQueries({ queryKey: ['master-orgs'] });
    },
    onError: (e) => setErr(e instanceof ApiError ? e.message : 'Erro ao criar organização.'),
  });

  const toggleOrgMut = useMutation({
    mutationFn: (org: Organization) =>
      api.updateOrganizationMaster(org.id, { is_active: !org.is_active }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['master-orgs'] }),
  });

  const createAdmMut = useMutation({
    mutationFn: () => {
      if (!selectedOrg) throw new Error('Selecione uma organização');
      return api.createOrgAdmin(selectedOrg.id, {
        full_name: admName,
        email: admEmail,
        password: admPass,
        pin: admPin || undefined,
      });
    },
    onSuccess: () => {
      setAdmName('');
      setAdmEmail('');
      setAdmPass('');
      setAdmPin('');
      setErr(null);
      setMsg(`Administrador criado para ${selectedOrg?.name}!`);
      setSelectedOrg(null);
    },
    onError: (e) => setErr(e instanceof ApiError ? e.message : 'Erro ao criar ADM.'),
  });

  const handleCreateOrg = (e: FormEvent) => {
    e.preventDefault();
    setMsg(null);
    setErr(null);
    createOrgMut.mutate();
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          Painel Superadministrador (ADM_MASTER)
        </h1>
        <p className="text-sm text-slate-500">
          Gestão global multi-tenant de organizações, saúde do banco e administradores.
        </p>
      </div>

      {metricsQuery.data && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          <div className="rounded-xl border border-slate-200 bg-white p-3.5">
            <p className="text-[11px] font-semibold text-slate-500 flex items-center gap-1">
              <Activity className="h-3.5 w-3.5 text-emerald-600" /> Banco
            </p>
            <p className="mt-1 text-lg font-bold text-emerald-700 uppercase">
              {metricsQuery.data.database_status}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-3.5">
            <p className="text-[11px] font-semibold text-slate-500">Organizações</p>
            <p className="mt-1 text-lg font-bold text-slate-900">
              {metricsQuery.data.active_organizations}/{metricsQuery.data.total_organizations}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-3.5">
            <p className="text-[11px] font-semibold text-slate-500">Usuários</p>
            <p className="mt-1 text-lg font-bold text-slate-900">{metricsQuery.data.total_users}</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-3.5">
            <p className="text-[11px] font-semibold text-slate-500">Batidas (NSR)</p>
            <p className="mt-1 text-lg font-bold text-slate-900">
              {metricsQuery.data.total_time_entries}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-3.5">
            <p className="text-[11px] font-semibold text-slate-500">Ajustes</p>
            <p className="mt-1 text-lg font-bold text-slate-900">
              {metricsQuery.data.total_adjustments}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-3.5">
            <p className="text-[11px] font-semibold text-slate-500 flex items-center gap-1">
              <ShieldAlert className="h-3.5 w-3.5 text-amber-500" /> Alertas 24h
            </p>
            <p className="mt-1 text-lg font-bold text-amber-700">
              {metricsQuery.data.recent_security_alerts}
            </p>
          </div>
        </div>
      )}

      {msg && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {msg}
        </div>
      )}
      {err && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {err}
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <form
          onSubmit={handleCreateOrg}
          className="lg:col-span-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3.5 h-fit"
        >
          <div className="flex items-center gap-2 font-bold text-slate-900">
            <Building2 className="h-4 w-4 text-indigo-600" />
            Nova Organização
          </div>
          <input
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Razão social / Nome"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
          <input
            required
            value={cnpj}
            onChange={(e) => setCnpj(e.target.value)}
            placeholder="CNPJ ou Documento"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
          <button
            type="submit"
            disabled={createOrgMut.isPending}
            className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-indigo-600 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            Criar Organização
          </button>
        </form>

        <div className="lg:col-span-8 space-y-4">
          <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-sm">
            <div className="border-b border-slate-100 px-5 py-3.5 text-sm font-bold text-slate-900">
              Organizações Cadastradas ({orgsQuery.data?.length ?? 0})
            </div>
            <div className="divide-y divide-slate-100">
              {(orgsQuery.data ?? []).map((org) => (
                <div key={org.id} className="flex items-center justify-between px-5 py-3.5">
                  <div>
                    <p className="font-semibold text-slate-900">{org.name}</p>
                    <p className="text-xs text-slate-500">
                      {org.cnpj_or_doc} • {org.timezone}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                        org.is_active
                          ? 'bg-emerald-50 text-emerald-700'
                          : 'bg-rose-50 text-rose-700'
                      }`}
                    >
                      {org.is_active ? 'Ativa' : 'Suspensa'}
                    </span>
                    <button
                      onClick={() => setSelectedOrg(org)}
                      className="inline-flex items-center gap-1 rounded-lg bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 cursor-pointer"
                    >
                      <UserPlus className="h-3.5 w-3.5" />
                      Criar ADM
                    </button>
                    <button
                      onClick={() => toggleOrgMut.mutate(org)}
                      className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 cursor-pointer"
                    >
                      {org.is_active ? 'Suspender' : 'Reativar'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {selectedOrg && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                createAdmMut.mutate();
              }}
              className="rounded-2xl border border-indigo-200 bg-white p-5 shadow-sm space-y-3"
            >
              <div className="flex items-center justify-between">
                <h3 className="font-bold text-sm text-slate-900">
                  Novo Administrador para {selectedOrg.name}
                </h3>
                <button
                  type="button"
                  onClick={() => setSelectedOrg(null)}
                  className="text-xs text-slate-500 cursor-pointer"
                >
                  Cancelar
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  required
                  value={admName}
                  onChange={(e) => setAdmName(e.target.value)}
                  placeholder="Nome completo"
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
                <input
                  required
                  type="email"
                  value={admEmail}
                  onChange={(e) => setAdmEmail(e.target.value)}
                  placeholder="E-mail"
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
                <input
                  required
                  type="password"
                  minLength={8}
                  value={admPass}
                  onChange={(e) => setAdmPass(e.target.value)}
                  placeholder="Senha (mín. 8 chars)"
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
                <input
                  value={admPin}
                  maxLength={6}
                  onChange={(e) => setAdmPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="PIN opcional (6 dígitos)"
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                />
              </div>
              <button
                type="submit"
                disabled={createAdmMut.isPending}
                className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 cursor-pointer"
              >
                Criar Administrador
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
