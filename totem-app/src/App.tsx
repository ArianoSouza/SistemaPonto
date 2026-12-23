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
      <div className="min-h-[100dvh] w-full bg-slate-950 flex items-center justify-center text-sm text-slate-300">
        Iniciando PontoSync Totem...
      </div>
    );
  }

  if (!user) {
    return <LoginView onLoggedIn={(u) => setUser(u)} />;
  }

  return <TotemView user={user} onLoggedOut={() => setUser(null)} />;
}

export default App;
