import { ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { refreshSession } from './api';
import { LoginView } from './LoginView';
import { getSavedUser } from './storage';
import { TotemView } from './TotemView';
import type { AuthUser } from './types';

export function App() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [hydrating, setHydrating] = useState(true);

  useEffect(() => {
    let active = true;
    const init = async () => {
      const saved = getSavedUser();
      if (saved && saved.role === 'TOTEM') {
        const refreshed = await refreshSession();
        if (active && refreshed?.user) {
          setUser(refreshed.user);
        }
      }
      if (active) setHydrating(false);
    };
    void init();
    return () => {
      active = false;
    };
  }, []);

  if (hydrating) {
    return (
      <div className="min-h-[100dvh] w-full bg-[#F4F6FA] flex flex-col items-center justify-center gap-3">
        <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-blue-600 text-white shadow-sm animate-pulse">
          <ShieldCheck className="h-5 w-5" />
        </div>
        <p className="text-sm font-medium text-slate-500">Iniciando PontoSync Totem...</p>
      </div>
    );
  }

  if (!user) {
    return <LoginView onLoggedIn={(u) => setUser(u)} />;
  }

  return <TotemView user={user} onLoggedOut={() => setUser(null)} />;
}

export default App;
