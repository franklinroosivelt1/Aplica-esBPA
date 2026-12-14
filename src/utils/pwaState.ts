// Estado do service worker compartilhado entre o registro (main.tsx),
// o banner de atualização confirmada (OfflineIndicator).
//
// A atualização é confirmada pelo usuário (registerType: 'prompt'): quando
// uma nova versão termina de baixar, ela fica aguardando e a versão atual
// continua funcionando até "Atualizar agora" ser
// tocado. Nada troca de versão sozinho no meio de uma operação.

export type PwaUpdateFn = (reloadPage?: boolean) => Promise<void>;

export interface PwaState {
  /** Nova versão baixada e aguardando confirmação para ativar. */
  needRefresh: boolean;
  /** Arquivos da versão atual já estão em cache para uso offline. */
  offlineReady: boolean;
}

let updateFn: PwaUpdateFn | null = null;
let state: PwaState = { needRefresh: false, offlineReady: false };
const listeners = new Set<(state: PwaState) => void>();

const emit = () => {
  listeners.forEach((listener) => listener(state));
};

export function getPwaState(): PwaState {
  return state;
}

export function subscribePwaState(listener: (state: PwaState) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Chamado pelo registerSW (onNeedRefresh) guardando a função de atualização. */
export function setPwaUpdateAvailable(fn: PwaUpdateFn): void {
  updateFn = fn;
  state = { ...state, needRefresh: true };
  emit();
}

/** Chamado pelo registerSW (onOfflineReady). */
export function markPwaCacheReady(): void {
  state = { ...state, offlineReady: true };
  emit();
}

/**
 * Aplica a atualização aguardando e recarrega o aplicativo na nova versão.
 * Retorna false se não houver atualização aguardando.
 */
export async function applyPwaUpdate(): Promise<boolean> {
  if (!updateFn) return false;
  await updateFn(true);
  return true;
}
