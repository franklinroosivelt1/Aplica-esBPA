import { useEffect, useState } from 'react';
import { isIOSDevice, isStandaloneDisplay } from './iosCompat';
import { isNativeApp } from './native';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(false);
  const [isIOS, setIsIOS] = useState(false);
  const [isStandalone, setIsStandalone] = useState(false);

  useEffect(() => {
    // Dentro do APK já é o aplicativo instalado: nunca oferecer
    // "Instalar Aplicativo" (a WebView não é standalone, então sem
    // esta checagem o banner aparecia na tela inicial do APK).
    // Na web, standalone = aberto pelo ícone da Tela de Início.
    const standalone =
      isStandaloneDisplay() ||
      document.referrer.includes('android-app://');
    setIsStandalone(standalone && !isNativeApp());
    setIsInstalled(isNativeApp() || standalone);

    // Detect iOS devices (inclui iPadOS que se anuncia como Macintosh)
    setIsIOS(isIOSDevice());

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, []);

  const install = async () => {
    if (!deferredPrompt) return false;
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      setIsInstalled(true);
      setDeferredPrompt(null);
      return true;
    }
    return false;
  };

  return {
    isInstallable: !!deferredPrompt && !isNativeApp(),
    isInstalled,
    isStandalone,
    isIOS,
    install,
  };
}
