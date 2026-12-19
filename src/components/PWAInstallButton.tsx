import React, { useState } from 'react';
import { Download, Smartphone, X, Check, Share, MoreVertical, ShieldCheck } from 'lucide-react';
import { usePWAInstall } from '../utils/usePWAInstall';

const IOS_STORAGE_NOTE_KEY = 'bpa_ios_storage_note_seen';

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isStandalone, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);
  const [showAndroidGuide, setShowAndroidGuide] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [storageNoteSeen, setStorageNoteSeen] = useState<boolean>(() => {
    try {
      return localStorage.getItem(IOS_STORAGE_NOTE_KEY) === 'true';
    } catch {
      return false;
    }
  });

  // Já instalado (ícone da Tela de Início ou APK): sem convite de
  // instalação. No iPhone fica só, uma única vez, o aviso honesto do
  // limite do Safari: ele pode limpar dados de sites pouco usados, por
  // isso o uso pelo ícone e a exportação do importante importam. Se o
  // Safari limpar o armazenamento, o aviso volta junto com o resto.
  if (isInstalled) {
    if (!isIOS || !isStandalone || storageNoteSeen) return null;
    return (
      <div
        id="ios-storage-note"
        className="w-full bg-amber-50 border border-amber-300 rounded-2xl p-3.5 shadow-sm mt-2 mb-2 text-amber-950"
      >
        <p className="text-[11px] font-semibold leading-snug">
          No iPhone, abra sempre pelo ícone da Tela de Início e use o aplicativo com
          regularidade: o Safari pode limpar os dados de sites pouco usados.
          Compartilhe/exporte os registros importantes para guardá-los fora do aplicativo.
        </p>
        <button
          type="button"
          onClick={() => {
            try {
              localStorage.setItem(IOS_STORAGE_NOTE_KEY, 'true');
            } catch {
              // Sem gravar, o aviso só reaparece na próxima abertura.
            }
            setStorageNoteSeen(true);
          }}
          className="mt-2 px-3 py-1.5 bg-amber-600 text-white rounded-lg text-[11px] font-black uppercase tracking-wider cursor-pointer"
        >
          Entendi
        </button>
      </div>
    );
  }

  const handleInstallClick = async () => {
    if (isInstallable) {
      setInstalling(true);
      try {
        await install();
      } finally {
        setInstalling(false);
      }
    } else {
      setShowAndroidGuide(true);
    }
  };

  // Chromium / Android with native prompt
  if (isInstallable) {
    return (
      <div 
        id="pwa-install-banner"
        className="w-full bg-military-800 border border-military-500/60 rounded-2xl p-3.5 flex items-center justify-between gap-3 shadow-md mt-2 mb-2"
      >
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-military-500 text-white flex items-center justify-center shrink-0 shadow-sm">
            <Smartphone className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h4 className="text-xs font-black uppercase text-military-100 tracking-wide">
              Instalar Aplicativo
            </h4>
            <p className="text-[11px] text-military-400 font-medium truncate">
              Abrir como aplicativo neste aparelho
            </p>
          </div>
        </div>

        <button
          onClick={handleInstallClick}
          disabled={installing}
          id="btn-install-pwa"
          className="shrink-0 flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-military-300 hover:bg-military-200 text-military-950 font-black text-xs uppercase tracking-wider shadow-sm transition active:scale-95 cursor-pointer"
        >
          <Download className="w-3.5 h-3.5" />
          <span>{installing ? 'Instalando...' : 'Instalar'}</span>
        </button>
      </div>
    );
  }

  // iOS Safari flow
  if (isIOS) {
    return (
      <>
        <div 
          id="pwa-install-banner-ios"
          className="w-full bg-military-800 border border-military-700 rounded-2xl p-3.5 flex items-center justify-between gap-3 shadow-md mt-2 mb-2"
        >
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <div className="w-10 h-10 rounded-xl bg-military-700 text-military-200 flex items-center justify-center shrink-0">
              <Smartphone className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h4 className="text-xs font-black uppercase text-military-100 tracking-wide leading-tight">
                Instalar Aplicativo (iOS)
              </h4>
              <p className="text-[11px] text-military-400 font-medium leading-tight">
                Adicione à Tela de Início do iPhone
              </p>
            </div>
          </div>

          <button
            onClick={() => setShowIOSGuide(true)}
            id="btn-install-ios"
            className="shrink-0 flex items-center gap-1.5 px-3 py-2 rounded-xl bg-military-700 hover:bg-military-600 text-military-100 font-bold text-xs uppercase tracking-wider transition active:scale-95 cursor-pointer"
          >
            <span>Instruções</span>
          </button>
        </div>

        {showIOSGuide && (
          <div 
            id="ios-install-modal"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4 animate-in fade-in"
          >
            <div className="w-full max-w-sm rounded-2xl bg-military-850 border border-military-700 p-5 shadow-2xl text-military-100">
              <div className="flex items-center justify-between pb-3 border-b border-military-750">
                <h3 className="text-sm font-black uppercase tracking-wider text-military-100">
                  Instalar no iPhone / iPad
                </h3>
                <button 
                  onClick={() => setShowIOSGuide(false)}
                  className="p-1 rounded-lg hover:bg-military-750 text-military-400"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              
              <div className="py-4 space-y-3 text-xs text-military-300">
                <div className="flex items-start gap-3">
                  <span className="w-6 h-6 rounded-full bg-military-700 text-military-100 font-bold flex items-center justify-center shrink-0 text-[11px]">1</span>
                  <p>
                    No navegador Safari, toque no botão <strong>Compartilhar</strong> <Share className="w-3.5 h-3.5 inline mx-1" /> na barra inferior.
                  </p>
                </div>
                <div className="flex items-start gap-3">
                  <span className="w-6 h-6 rounded-full bg-military-700 text-military-100 font-bold flex items-center justify-center shrink-0 text-[11px]">2</span>
                  <p>
                    Role para baixo e selecione a opção <strong>Adicionar à Tela de Início</strong>.
                  </p>
                </div>
                <div className="flex items-start gap-3">
                  <span className="w-6 h-6 rounded-full bg-military-700 text-military-100 font-bold flex items-center justify-center shrink-0 text-[11px]">3</span>
                  <p>
                    Confirme tocando em <strong>Adicionar</strong> no canto superior direito.
                  </p>
                </div>
              </div>

              <p className="text-[11px] leading-snug text-military-400 pb-4">
                Depois de instalado, abra sempre pelo ícone e use com regularidade:
                o Safari pode limpar os dados de sites pouco usados. Compartilhe/exporte
                os registros importantes para guardá-los fora do aplicativo.
              </p>

              <button
                onClick={() => setShowIOSGuide(false)}
                className="w-full py-2.5 rounded-xl bg-military-300 hover:bg-military-200 text-military-950 font-black text-xs uppercase tracking-wider shadow-md transition"
              >
                Entendi
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  // Android / Browser fallback when beforeinstallprompt has not fired
  return (
    <>
      <div 
        id="pwa-install-banner-fallback"
        className="w-full bg-military-800 border border-military-700 rounded-2xl p-3.5 flex items-center justify-between gap-3 shadow-md mt-2 mb-2"
      >
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-military-700 text-military-200 flex items-center justify-center shrink-0">
            <Smartphone className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h4 className="text-xs font-black uppercase text-military-100 tracking-wide">
              Instalar Aplicativo
            </h4>
            <p className="text-[11px] text-military-400 font-medium truncate">
              Abrir como aplicativo neste aparelho
            </p>
          </div>
        </div>

        <button
          onClick={() => setShowAndroidGuide(true)}
          id="btn-install-fallback"
          className="shrink-0 flex items-center gap-1.5 px-3 py-2 rounded-xl bg-military-700 hover:bg-military-600 text-military-100 font-bold text-xs uppercase tracking-wider transition active:scale-95 cursor-pointer"
        >
          <span>Instalar</span>
        </button>
      </div>

      {showAndroidGuide && (
        <div 
          id="android-install-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4 animate-in fade-in"
        >
          <div className="w-full max-w-sm rounded-2xl bg-military-850 border border-military-700 p-5 shadow-2xl text-military-100">
            <div className="flex items-center justify-between pb-3 border-b border-military-750">
              <h3 className="text-sm font-black uppercase tracking-wider text-military-100">
                Instalar no Navegador
              </h3>
              <button 
                onClick={() => setShowAndroidGuide(false)}
                className="p-1 rounded-lg hover:bg-military-750 text-military-400"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            
            <div className="py-4 space-y-3 text-xs text-military-300">
              <div className="flex items-start gap-3">
                <span className="w-6 h-6 rounded-full bg-military-700 text-military-100 font-bold flex items-center justify-center shrink-0 text-[11px]">1</span>
                <p>
                  Toque no menu do seu navegador (os <strong>três pontos</strong> <MoreVertical className="w-3.5 h-3.5 inline mx-0.5" /> no canto superior ou inferior).
                </p>
              </div>
              <div className="flex items-start gap-3">
                <span className="w-6 h-6 rounded-full bg-military-700 text-military-100 font-bold flex items-center justify-center shrink-0 text-[11px]">2</span>
                <p>
                  Toque em <strong>Instalar aplicativo</strong> ou <strong>Adicionar à tela inicial</strong>.
                </p>
              </div>
              <div className="flex items-start gap-3">
                <span className="w-6 h-6 rounded-full bg-military-700 text-military-100 font-bold flex items-center justify-center shrink-0 text-[11px]">3</span>
                <p>
                  O aplicativo ficará instalado neste aparelho, com ícone na tela inicial, pronto para o uso em campo.
                </p>
              </div>
            </div>

            <button
              onClick={() => setShowAndroidGuide(false)}
              className="w-full py-2.5 rounded-xl bg-military-300 hover:bg-military-200 text-military-950 font-black text-xs uppercase tracking-wider shadow-md transition"
            >
              Entendi
            </button>
          </div>
        </div>
      )}
    </>
  );
};
