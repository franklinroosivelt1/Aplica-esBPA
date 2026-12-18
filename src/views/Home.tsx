import { motion } from 'motion/react';
import { Camera, Calculator, Shield, ShieldCheck, Map, FileImage, BookOpen, ChevronRight } from 'lucide-react';
import { APP_VERSION } from '../utils/appInfo';
import { PWAInstallButton } from '../components/PWAInstallButton';
type View = 'home' | 'camstamp' | 'cubagem' | 'mandados' | 'fotopdf' | 'mapas' | 'validardof' | 'blocodenotas';
interface MenuItem { id: View; label: string; icon: any; externalUrl?: string; chipClassName: string; }
interface HomeProps { onNavigate: (view: View) => void; offlineMode?: boolean; }

// Estilo 5 híbrido aprovado: Foto Georreferenciada e Mapas Georreferenciados
// em cartões grandes de destaque lado a lado no topo, demais módulos em
// lista simples abaixo. Fundo claro cinza-azulado, cartões brancos bem
// arredondados, ícones em chips suaves só na paleta azul-petróleo /
// verde-esmeralda / azul suave. Sem busca, sem resumo, sem barra inferior.
// Nomes e destinos iguais aos do original.
export default function Home({ onNavigate, offlineMode }: HomeProps) {
  const featuredItems: MenuItem[] = [
    { id: 'camstamp', label: 'Foto Georreferenciada', icon: Camera, chipClassName: 'bg-emerald-100 text-emerald-700' },
    { id: 'mapas', label: 'Mapas Georreferenciados', icon: Map, chipClassName: 'bg-sky-100 text-[#14707f]' },
  ];
  const listItems: MenuItem[] = [
    { id: 'cubagem', label: 'Cubagem de Madeiras', icon: Calculator, chipClassName: 'bg-sky-100 text-sky-700' },
    { id: 'validardof', label: 'Validar DOF', icon: ShieldCheck, externalUrl: 'https://dof.ibama.gov.br/autenticidade/', chipClassName: 'bg-teal-100 text-[#123c4d]' },
    { id: 'mandados', label: 'Buscar Mandado de Prisão', icon: Shield, chipClassName: 'bg-sky-100 text-[#14707f]' },
    { id: 'fotopdf', label: 'Fotos em PDF', icon: FileImage, chipClassName: 'bg-emerald-100 text-emerald-700' },
    { id: 'blocodenotas', label: 'Bloco de Notas', icon: BookOpen, chipClassName: 'bg-teal-100 text-teal-700' },
  ];

  const renderItem = (item: MenuItem, index: number, featured: boolean) => {
    const IconComp = item.icon;
    const sharedClassName = featured
      ? 'w-full text-left rounded-3xl p-4 flex flex-col items-start gap-3 transition-all duration-150 cursor-pointer shadow-sm group border bg-military-800 hover:border-military-600/60 text-military-100 border-military-750'
      : 'w-full text-left rounded-3xl p-3.5 flex items-center justify-between gap-3.5 transition-all duration-150 cursor-pointer shadow-sm group border bg-military-800 hover:border-military-600/60 text-military-100 border-military-750';
    const innerContent = featured ? (
      <>
        <div className={`p-3 rounded-2xl shrink-0 flex items-center justify-center ${item.chipClassName}`}>
          <IconComp className="w-6 h-6" strokeWidth={2.2} />
        </div>
        <h3 className="font-black text-sm sm:text-base leading-snug text-military-100">{item.label}</h3>
      </>
    ) : (
      <>
        <div className={`p-2.5 rounded-2xl shrink-0 flex items-center justify-center ${item.chipClassName}`}>
          <IconComp className="w-5 h-5" strokeWidth={2.2} />
        </div>
        <div className="flex-1 min-w-0">
          <h3 className="font-black text-sm sm:text-base leading-tight truncate text-military-100">{item.label}</h3>
        </div>
        <div className="w-8 h-8 rounded-full flex items-center justify-center shrink-0 transition-all bg-military-900 border border-military-750 text-military-400 group-hover:translate-x-0.5">
          <ChevronRight className="w-4 h-4" />
        </div>
      </>
    );
    if (item.externalUrl && !offlineMode) {
      return (
        <motion.a key={item.id} href={item.externalUrl} target="_blank" rel="noopener noreferrer"
          onClick={() => onNavigate(item.id)}
          initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
          transition={{ delay: index * 0.03, duration: 0.15 }}
          whileHover={{ scale: 1.01 }} whileTap={{ scale: 0.98 }}
          className={sharedClassName} id={`btn-menu-${item.id}`}>{innerContent}</motion.a>
      );
    }
    return (
      <motion.button key={item.id} onClick={() => onNavigate(item.id)}
        initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
        transition={{ delay: index * 0.03, duration: 0.15 }}
        whileHover={{ scale: 1.01 }} whileTap={{ scale: 0.98 }}
        className={sharedClassName} id={`btn-menu-${item.id}`}>{innerContent}</motion.button>
    );
  };

  return (
    <div className="flex flex-col min-h-[90dvh] justify-between pb-8 pt-1" id="home-container">
      <div className="w-full space-y-3.5">
        <motion.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.2, ease: "easeOut" }}
          className="relative bg-military-800 border border-military-750 py-4 px-5 rounded-3xl overflow-hidden text-center shadow-sm"
          id="header-card">
          <div className="relative z-10 flex flex-col items-center justify-center">
            <h1 className="text-xl sm:text-2xl font-black tracking-tight text-military-300 uppercase font-sans">APLICAÇÕES BPA</h1>
            <p className="text-xs sm:text-[13px] text-military-450 mt-1 max-w-[340px] mx-auto leading-normal font-bold uppercase tracking-wider">
              Plataforma de Gestão de Campo e Fiscalização
            </p>
          </div>
        </motion.div>

        <div className="grid grid-cols-2 gap-3 px-0.5" id="menu-featured-container">
          {featuredItems.map((item, index) => renderItem(item, index, true))}
        </div>

        <div className="w-full space-y-2.5 px-0.5" id="menu-list-container">
          {listItems.map((item, index) => renderItem(item, index + featuredItems.length, false))}
        </div>

        <div className="pt-2" id="bottom-pwa-install-container">
          <PWAInstallButton />
        </div>
      </div>

      <footer className="pt-6 pb-2 text-center" id="footer">
        <div className="flex items-center justify-center gap-2 mb-1">
          <div className="w-2 h-2 bg-emerald-500 rounded-full animate-pulse" />
          <span className="text-xs font-mono tracking-wider uppercase text-military-300 font-extrabold">
            BPA • Operação e Fiscalização Integrada
          </span>
        </div>
        <p className="text-[11px] text-military-400 uppercase tracking-widest font-mono font-medium">
          Acre • Fiscalização e gestão de campo
        </p>
        <p className="text-[11px] text-military-400 font-mono font-medium mt-1">
          Aplicações BPA • versão {APP_VERSION}
        </p>
      </footer>
    </div>
  );
}
