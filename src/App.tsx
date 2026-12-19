import { useState, useEffect, useCallback, useRef } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { 
  ChevronLeft
} from 'lucide-react';
import Home from './views/Home';
import brandLogo from './assets/images/batalhao_ambiental_logo_1779854041969.png';

import CamStamp from './views/CamStamp';
import CubagemBPA from './views/CubagemBPA';
import FotoPDF from './views/FotoPDF';
import ValidarDOF from './views/ValidarDOF';
import PresidentMaps from './views/PresidentMaps';
import BuscarMandados from './views/BuscarMandados';
import BlocoDeNotas from './views/BlocoDeNotas';
import { OfflineIndicator } from './components/OfflineIndicator';
import { isNativeApp } from './utils/native';
import { STORAGE_ERROR_EVENT } from './utils/iosCompat';

// Verificação de conectividade prévia antes de inicializar ou renderizar a interface
const isInitialOfflineMode = (): boolean => {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return true;
  }
  try {
    if (typeof localStorage !== 'undefined' && localStorage.getItem('bpa_force_offline_cache') === 'true') {
      return true;
    }
    if (typeof sessionStorage !== 'undefined' && sessionStorage.getItem('bpa_offline_mode') === 'true') {
      return true;
    }
  } catch (e) {}
  return false;
};

function LoadingView({ message = "Carregando módulo..." }: { message?: string }) {
  return (
    <div className="flex flex-col items-center justify-center min-h-[60dvh] text-center p-8 bg-military-900 border border-military-850 rounded-3xl m-4">
      <div className="w-12 h-12 border-4 border-military-800 border-t-military-300 rounded-full animate-spin mb-4" />
      <h2 className="text-lg font-bold uppercase tracking-wider text-military-100">{message}</h2>
      <p className="text-[10px] text-military-450 uppercase tracking-widest font-mono mt-1">Aplicações BPA</p>
    </div>
  );
}

export type View = 'home' | 'camstamp' | 'cubagem' | 'mandados' | 'fotopdf' | 'mapas' | 'validardof' | 'blocodenotas';

const VIEW_IDS: View[] = ['home', 'camstamp', 'cubagem', 'mandados', 'fotopdf', 'mapas', 'validardof', 'blocodenotas'];

function viewFromHistoryState(): View | null {
  try {
    const state = window.history.state as { bpaView?: string } | null;
    return state?.bpaView && (VIEW_IDS as string[]).includes(state.bpaView)
      ? (state.bpaView as View)
      : null;
  } catch {
    return null;
  }
}

export default function App() {
  // Estado 'offline-mode' que desabilita componentes dependentes de rede antes mesmo de renderizar a interface
  const [offlineMode, setOfflineMode] = useState<boolean>(isInitialOfflineMode);
  // Na web/PWA, recarregar a página dentro de um módulo volta para ele
  // (o estado do histórico guarda a tela; os dados já são persistidos).
  const [currentView, setCurrentView] = useState<View>(() =>
    isNativeApp() ? 'home' : (viewFromHistoryState() ?? 'home'));
  const [storageError, setStorageError] = useState<string | null>(null);

  // Armazenamento cheio/indisponível ao salvar (ex.: quota do Safari):
  // aviso claro e dispensável; nenhum dado é apagado automaticamente.
  useEffect(() => {
    const onStorageError = (event: Event) => {
      const message = (event as CustomEvent<{ message?: string }>).detail?.message;
      if (message) setStorageError(message);
    };
    window.addEventListener(STORAGE_ERROR_EVENT, onStorageError);
    return () => window.removeEventListener(STORAGE_ERROR_EVENT, onStorageError);
  }, []);

  useEffect(() => {
    const handleOffline = () => {
      console.log('[BPA App] navigator.onLine = false: Estado offline-mode ativado');
      setOfflineMode(true);
      document.documentElement.setAttribute('data-offline-mode', 'true');
    };

    const handleOnline = () => {
      console.log('[BPA App] navigator.onLine = true: Conexão detectada');
      setOfflineMode(false);
      document.documentElement.removeAttribute('data-offline-mode');
      try {
        localStorage.removeItem('bpa_force_offline_cache');
        sessionStorage.removeItem('bpa_offline_mode');
      } catch (e) {}
    };

    if (offlineMode) {
      document.documentElement.setAttribute('data-offline-mode', 'true');
    } else {
      document.documentElement.removeAttribute('data-offline-mode');
    }

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);

    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, [offlineMode]);

  // Navegação com histórico na web/PWA: igual ao botão voltar do APK,
  // o voltar do navegador/Safari (e o gesto de voltar) sai do módulo
  // para a tela inicial em vez de sair do aplicativo. No APK quem
  // manda é o botão voltar do Android (efeito abaixo), sem histórico.
  const currentViewRef = useRef(currentView);
  currentViewRef.current = currentView;
  const navigate = useCallback((view: View) => {
    if (currentViewRef.current === view) return;
    currentViewRef.current = view;
    if (!isNativeApp()) {
      try {
        window.history.pushState({ bpaView: view }, '', window.location.href);
      } catch {
        // Histórico indisponível: a navegação na tela continua valendo.
      }
    }
    setCurrentView(view);
  }, []);

  const goHome = useCallback(() => {
    if (!isNativeApp() && viewFromHistoryState() !== null
      && viewFromHistoryState() !== 'home') {
      window.history.back(); // o popstate abaixo troca para a tela inicial
      return;
    }
    setCurrentView('home');
  }, []);

  useEffect(() => {
    if (isNativeApp()) return;
    if (viewFromHistoryState() === null) {
      try {
        window.history.replaceState({ bpaView: currentView }, '', window.location.href);
      } catch {
        // Sem histórico, o aplicativo continua utilizável pelos botões.
      }
    }
    const onPopState = () => {
      setCurrentView(viewFromHistoryState() ?? 'home');
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
    // Só na abertura: currentView inicial é a tela restaurada/inicial.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Botão voltar do Android (APK): volta para a tela inicial do app em vez
  // de fechar de repente; na tela inicial, sai do aplicativo.
  useEffect(() => {
    if (!isNativeApp()) return;
    let remove: (() => void) | undefined;
    void (async () => {
      const { App: CapacitorApp } = await import('@capacitor/app');
      const handle = await CapacitorApp.addListener('backButton', () => {
        if (currentView !== 'home') {
          setCurrentView('home');
        } else {
          void CapacitorApp.exitApp();
        }
      });
      remove = () => void handle.remove();
    })();
    return () => remove?.();
  }, [currentView]);

  const renderView = () => {
    switch (currentView) {
      case 'home':
        return <Home onNavigate={navigate} offlineMode={offlineMode} />;
      case 'camstamp':
        return <CamStamp onBack={goHome} />;
      case 'cubagem':
        return <CubagemBPA onBack={goHome} />;
      case 'mandados':
        return <BuscarMandados onBack={goHome} />;
      case 'blocodenotas':
        return <BlocoDeNotas onBack={goHome} />;
      case 'fotopdf':
        return <FotoPDF onBack={goHome} />;
      case 'mapas':
        return <PresidentMaps onBack={goHome} />;
      case 'validardof':
        return <ValidarDOF onBack={goHome} offlineMode={offlineMode} />;
      default:
        return <Home onNavigate={navigate} offlineMode={offlineMode} />;
    }
  };

  const isHome = currentView === 'home';

  return (
    <div className="min-h-dvh bg-military-900 text-military-100 font-sans selection:bg-military-500 selection:text-white transition-colors duration-200">
      {/* App Header (Sticky when not in custom view layouts) */}
      {currentView !== 'home' && currentView !== 'camstamp' && currentView !== 'mapas' && currentView !== 'fotopdf' && currentView !== 'cubagem' && currentView !== 'validardof' && currentView !== 'mandados' && currentView !== 'blocodenotas' && (
        <header className="sticky top-0 z-50 bg-military-800/80 backdrop-blur-md border-b border-military-700 px-4 pb-3 pt-[calc(0.75rem+env(safe-area-inset-top,0px))] flex items-center justify-between">
          <button 
            onClick={goHome}
            className="p-2 hover:bg-military-700 rounded-lg transition-colors flex items-center gap-2 group"
          >
            <ChevronLeft className="w-5 h-5 group-hover:-translate-x-1 transition-transform" />
            <span className="font-medium text-sm">Voltar</span>
          </button>
          
          <div className="flex items-center gap-1.5">
            <div className="w-6 h-6 flex items-center justify-center overflow-hidden rounded-md border border-military-700">
              <img 
                src={brandLogo} 
                alt="Aplicações BPA" 
                className="w-full h-full object-cover"
                referrerPolicy="no-referrer" 
              />
            </div>
            <h1 className="text-sm font-bold tracking-tight uppercase">APLICAÇÕES BPA</h1>
          </div>
          
          <div className="w-10" /> {/* Spacer */}
        </header>
      )}

      <main className={`${currentView === 'camstamp' || currentView === 'fotopdf' || currentView === 'cubagem' || currentView === 'validardof' || currentView === 'mapas' || currentView === 'mandados' || currentView === 'blocodenotas' ? 'w-full' : 'max-w-md mx-auto'} min-h-dvh`}>
        <AnimatePresence mode="wait">
          <motion.div
            key={currentView}
            initial={{ opacity: 0, x: 20 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -20 }}
            transition={{ duration: 0.15, ease: "easeOut" }}
            className={currentView === 'camstamp' || currentView === 'fotopdf' || currentView === 'cubagem' || currentView === 'validardof' || currentView === 'mapas' || currentView === 'mandados' || currentView === 'blocodenotas' ? '' : 'p-4 pt-[calc(1.5rem+env(safe-area-inset-top,0px))] pb-[calc(1rem+env(safe-area-inset-bottom,0px))]'}
          >
            {renderView()}
          </motion.div>
        </AnimatePresence>
      </main>
      
      {/* Background Decals */}
      {!isHome && (
        <div className="fixed inset-0 pointer-events-none opacity-[0.03] overflow-hidden -z-10">
          <div className="absolute -top-24 -left-24 w-96 h-96 border-[40px] border-military-500 rounded-full" />
          <div className="absolute -bottom-24 -right-24 w-96 h-96 border-[40px] border-military-500 rounded-full" />
          <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[800px] h-[800px] border border-military-500/20 rotate-45" />
        </div>
      )}

      {storageError && (
        <div
          role="alert"
          className="fixed bottom-[calc(1rem+env(safe-area-inset-bottom,0px))] left-1/2 -translate-x-1/2 z-[600] w-[calc(100%-1rem)] max-w-md rounded-2xl bg-amber-50 border border-amber-400 px-4 py-3 text-amber-950 shadow-2xl"
        >
          <p className="text-xs font-bold leading-snug">{storageError}</p>
          <button
            type="button"
            onClick={() => setStorageError(null)}
            className="mt-2 px-3 py-1.5 bg-amber-600 text-white rounded-lg text-[11px] font-black uppercase tracking-wider cursor-pointer"
          >
            Entendi
          </button>
        </div>
      )}

      {/* Banner de atualização confirmada do PWA */}
      <OfflineIndicator />
    </div>
  );
}
