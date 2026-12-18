import React, { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { applyPwaUpdate, getPwaState, subscribePwaState } from '../utils/pwaState';

/**
 * Banner de atualização confirmada: a nova versão já baixou e está
 * aguardando. "Atualizar agora" ativa a nova versão e recarrega;
 * "Depois" dispensa o aviso sem trocar de versão — a atual continua
 * funcionando. O aviso volta na próxima abertura
 * enquanto a atualização estiver aguardando.
 */
export const OfflineIndicator: React.FC = () => {
  const [needRefresh, setNeedRefresh] = useState(getPwaState().needRefresh);
  const [dismissed, setDismissed] = useState(false);
  const [updating, setUpdating] = useState(false);

  useEffect(
    () =>
      subscribePwaState((state) => {
        setNeedRefresh(state.needRefresh);
        if (state.needRefresh) setDismissed(false);
      }),
    [],
  );

  if (!needRefresh || dismissed) return null;

  const handleUpdateNow = async () => {
    setUpdating(true);
    try {
      await applyPwaUpdate();
    } finally {
      setUpdating(false);
    }
  };

  return (
    <div
      id="update-available-banner"
      role="alert"
      className="fixed top-[calc(0.5rem+env(safe-area-inset-top,0px))] left-1/2 -translate-x-1/2 z-[500] w-[calc(100%-1rem)] max-w-md rounded-2xl bg-blue-700/95 backdrop-blur-md px-4 py-3 text-white shadow-2xl border border-sky-500/40"
    >
      <div className="flex items-start gap-3">
        <RefreshCw className={`w-4 h-4 text-sky-800 shrink-0 mt-0.5 ${updating ? 'animate-spin' : ''}`} />
        <div className="flex-1 min-w-0">
          <p className="text-xs font-black uppercase tracking-wide">Nova versão disponível</p>
          <p className="text-[11px] leading-snug text-blue-100 mt-0.5">
            A versão atual continua funcionando até você confirmar. Atualizar recarrega o aplicativo.
          </p>
        </div>
      </div>
      <div className="flex gap-2 mt-3">
        <button
          onClick={handleUpdateNow}
          disabled={updating}
          className="flex-1 px-3 py-2 bg-white text-blue-900 rounded-lg text-[11px] font-black uppercase tracking-wider hover:bg-blue-50 transition cursor-pointer disabled:opacity-60"
        >
          {updating ? 'Atualizando...' : 'Atualizar agora'}
        </button>
        <button
          onClick={() => setDismissed(true)}
          disabled={updating}
          className="flex-1 px-3 py-2 bg-blue-800/80 text-white border border-sky-500/40 rounded-lg text-[11px] font-black uppercase tracking-wider hover:bg-blue-800 transition cursor-pointer disabled:opacity-60"
        >
          Depois
        </button>
      </div>
    </div>
  );
};
