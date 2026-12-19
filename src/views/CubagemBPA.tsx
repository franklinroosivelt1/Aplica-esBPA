import { useState, useEffect, useRef } from 'react';
import { ClipboardList, Plus, Trash2, ChevronLeft, LayoutGrid, Trees, Info, AlertTriangle, X, Download } from 'lucide-react';
import {
  calculateBlocoVolume,
  calculateToraVolume,
  toraMeanDiameters,
  validateCubagemFields,
  volumeWithDiscount,
  maskMeasureInput,
  buildCubagemCsv,
} from '../utils/cubagem';
import { isNativeApp } from '../utils/native';
import { shareOrDownloadFile, fileDeliveryMessage, storageErrorMessage } from '../utils/iosCompat';

interface WoodEntry {
  id: string;
  type: 'tora' | 'bloco';
  volume: number;
  details: string;
  species: string;
  createdAt: number;
  selected: boolean;
  length?: number;
  d1?: number;
  d2?: number;
  d3?: number;
  d4?: number;
  width?: number;
  height?: number;
}

interface CubagemBPAProps {
  onBack: () => void;
}

interface NumericFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: string;
  placeholder?: string;
  /** Unidade exibida dentro do campo (m no comprimento, cm em D1–D4). */
  unit: 'm' | 'cm';
}

// Campo de medida: texto com teclado decimal para aceitar vírgula
// (type="number" rejeita vírgula em vários teclados/navegadores).
function NumericField({ label, value, onChange, error, placeholder, unit }: NumericFieldProps) {
  return (
    <div className="space-y-2">
      <label className="text-[10px] font-black text-military-400 uppercase tracking-[0.2em] px-1">{label}</label>
      <div className="relative">
        <input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={value}
          onChange={e => onChange(maskMeasureInput(e.target.value))}
          aria-invalid={Boolean(error)}
          aria-label={`${label}, em ${unit === 'm' ? 'metros' : 'centímetros'}`}
          className={`w-full bg-military-900 border rounded-2xl pl-5 pr-14 py-4 text-military-100 focus:outline-none transition-colors font-mono ${error ? 'border-red-500 focus:border-red-500' : 'border-military-700 focus:border-military-500'}`}
          placeholder={placeholder}
        />
        <span aria-hidden="true" className="absolute right-5 top-1/2 -translate-y-1/2 text-sm font-black text-military-400 select-none pointer-events-none">{unit}</span>
      </div>
      {error && (
        <p role="alert" className="text-xs font-bold text-red-600 leading-snug px-1">{error}</p>
      )}
    </div>
  );
}

export default function CubagemBPA({ onBack }: CubagemBPAProps) {
  const [activeTab, setActiveTab] = useState<'tora' | 'bloco'>('tora');
  // Same storage key/format as before ('bpa_wood_entries': WoodEntry[]).
  // A corrupt saved value no longer breaks the module, and it is not
  // overwritten until the user actually changes the list.
  const [initialData] = useState<{ entries: WoodEntry[]; loadError: string | null }>(() => {
    try {
      const saved = localStorage.getItem('bpa_wood_entries');
      if (!saved) return { entries: [], loadError: null };
      const parsed = JSON.parse(saved);
      if (!Array.isArray(parsed)) {
        return {
          entries: [],
          loadError: 'Os registros de cubagem salvos neste aparelho estão ilegíveis e não foram apagados. Novos lançamentos substituirão esse conteúdo ao salvar.',
        };
      }
      return { entries: parsed as WoodEntry[], loadError: null };
    } catch (e) {
      console.warn('Erro ao ler registros de cubagem salvos:', e);
      return {
        entries: [],
        loadError: 'Os registros de cubagem salvos neste aparelho estão ilegíveis e não foram apagados. Novos lançamentos substituirão esse conteúdo ao salvar.',
      };
    }
  });
  const [entries, setEntries] = useState<WoodEntry[]>(initialData.entries);
  const [saveError, setSaveError] = useState<string | null>(initialData.loadError);
  // Reference of the list as loaded/last saved: the effect only writes when
  // the user actually changed the list, so a corrupt saved value (or an
  // unchanged list on remount) is never overwritten by the initial state.
  const lastPersistedEntriesRef = useRef(initialData.entries);

  useEffect(() => {
    if (entries === lastPersistedEntriesRef.current) return;
    lastPersistedEntriesRef.current = entries;
    try {
      localStorage.setItem('bpa_wood_entries', JSON.stringify(entries));
      setSaveError(null);
    } catch (e) {
      console.warn("localStorage setItem failed:", e);
      setSaveError(`${storageErrorMessage(e, 'os registros de cubagem')} Eles continuam na tela, mas podem se perder ao fechar o aplicativo. Faça um novo lançamento para tentar salvar de novo.`);
    }
  }, [entries]);

  // Shared fields
  const [species, setSpecies] = useState('');
  // Mensagens de validação por campo, mostradas ao tentar adicionar.
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const clearFieldError = (key: string) =>
    setFieldErrors(prev => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });

  // Tora fields
  const [lengthTora, setLengthTora] = useState('');
  const [d1, setD1] = useState('');
  const [d2, setD2] = useState('');
  const [d3, setD3] = useState('');
  const [d4, setD4] = useState('');

  // Bloco fields
  const [lengthBloco, setLengthBloco] = useState('');
  const [widthBloco, setWidthBloco] = useState('');
  const [heightBloco, setHeightBloco] = useState('');

  // Validação/prévia dos campos atuais (aceita vírgula decimal).
  const toraCheck = validateCubagemFields({
    length: { raw: lengthTora, spec: { label: 'Comprimento da tora', kind: 'comprimentoM' } },
    d1: { raw: d1, spec: { label: 'Diâmetro D1 (topo)', kind: 'diametroCm' } },
    d2: { raw: d2, spec: { label: 'Diâmetro D2 (topo)', kind: 'diametroCm' } },
    d3: { raw: d3, spec: { label: 'Diâmetro D3 (base)', kind: 'diametroCm' } },
    d4: { raw: d4, spec: { label: 'Diâmetro D4 (base)', kind: 'diametroCm' } },
  });
  const blocoCheck = validateCubagemFields({
    length: { raw: lengthBloco, spec: { label: 'Comprimento do bloco', kind: 'comprimentoM' } },
    width: { raw: widthBloco, spec: { label: 'Largura do bloco', kind: 'dimensaoBlocoM' } },
    height: { raw: heightBloco, spec: { label: 'Altura do bloco', kind: 'dimensaoBlocoM' } },
  });

  const toraPreview =
    toraCheck.isValid
      ? calculateToraVolume(
          toraCheck.values.length!,
          toraCheck.values.d1!,
          toraCheck.values.d2!,
          toraCheck.values.d3!,
          toraCheck.values.d4!,
        )
      : null;
  const blocoPreview =
    blocoCheck.isValid
      ? calculateBlocoVolume(blocoCheck.values.length!, blocoCheck.values.width!, blocoCheck.values.height!)
      : null;

  const handleAddTora = () => {
    if (!toraCheck.isValid) {
      setFieldErrors(toraCheck.errors as Record<string, string>);
      return;
    }
    setFieldErrors({});
    const l = toraCheck.values.length!;
    const vD1 = toraCheck.values.d1!;
    const vD2 = toraCheck.values.d2!;
    const vD3 = toraCheck.values.d3!;
    const vD4 = toraCheck.values.d4!;
    const { dTop, dBase } = toraMeanDiameters(vD1, vD2, vD3, vD4);

    const newEntry: WoodEntry = {
      id: crypto.randomUUID(),
      type: 'tora',
      volume: calculateToraVolume(l, vD1, vD2, vD3, vD4),
      details: `${l}m | Topo: ${dTop.toFixed(1)}cm | Base: ${dBase.toFixed(1)}cm`,
      species: species || 'Não informada',
      createdAt: Date.now(),
      selected: true,
      length: l,
      d1: vD1,
      d2: vD2,
      d3: vD3,
      d4: vD4
    };

    // No record limit: old entries are never deleted silently.
    // A espécie é mantida para o próximo lançamento da mesma madeira.
    setEntries(prev => [newEntry, ...prev]);
    setLengthTora('');
    setD1('');
    setD2('');
    setD3('');
    setD4('');
  };

  const handleAddBloco = () => {
    if (!blocoCheck.isValid) {
      setFieldErrors(blocoCheck.errors as Record<string, string>);
      return;
    }
    setFieldErrors({});
    const l = blocoCheck.values.length!;
    const w = blocoCheck.values.width!;
    const h = blocoCheck.values.height!;

    const newEntry: WoodEntry = {
      id: crypto.randomUUID(),
      type: 'bloco',
      volume: calculateBlocoVolume(l, w, h),
      details: `${l}m x ${w}m x ${h}m`,
      species: species || 'Não informada',
      createdAt: Date.now(),
      selected: true,
      length: l,
      width: w,
      height: h
    };

    // No record limit: old entries are never deleted silently.
    // A espécie é mantida para o próximo lançamento da mesma madeira.
    setEntries(prev => [newEntry, ...prev]);
    setLengthBloco('');
    setWidthBloco('');
    setHeightBloco('');
  };

  const filteredEntries = entries.filter(e => e.type === activeTab);
  const selectedEntries = filteredEntries.filter(e => e.selected);
  const totalVolume = selectedEntries.reduce((acc, curr) => acc + curr.volume, 0);

  const toggleSelection = (id: string) => {
    setEntries(prev => prev.map(entry => 
      entry.id === id ? { ...entry, selected: !entry.selected } : entry
    ));
  };

  // Exporta TODAS as medidas (toras e blocos) em CSV completo.
  const handleExportMedidas = async () => {
    if (entries.length === 0) return;
    const csv = buildCubagemCsv(entries);
    const filename = `cubagem-medidas-${new Date().toISOString().slice(0, 10)}.csv`;
    try {
      // iPhone: folha de compartilhar (Salvar em Arquivos); Android/APK: download.
      const outcome = await shareOrDownloadFile(
        // BOM UTF-8: acentos (Espécie, Não) abrem certos no Excel/Numbers.
        new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' }),
        filename,
        { title: filename, native: isNativeApp() },
      );
      if (outcome !== 'downloaded') setSaveError(fileDeliveryMessage(outcome, filename));
    } catch (err) {
      console.error('Falha ao exportar CSV:', err);
      setSaveError('Não foi possível exportar o CSV de medidas. Tente de novo.');
    }
  };

  // Group entries by date
  const groupedEntries = filteredEntries.reduce((groups, entry) => {
    const date = new Date(entry.createdAt).toLocaleDateString('pt-BR');
    if (!groups[date]) groups[date] = [];
    groups[date].push(entry);
    return groups;
  }, {} as Record<string, WoodEntry[]>);

  const getDayLabel = (dateStr: string) => {
    const today = new Date().toLocaleDateString('pt-BR');
    if (dateStr === today) return 'Hoje';
    
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const yesterdayStr = yesterday.toLocaleDateString('pt-BR');
    if (dateStr === yesterdayStr) return 'Ontem';
    
    return dateStr;
  };

  return (
    <div className="flex flex-col space-y-6 pb-[calc(5rem+env(safe-area-inset-bottom,0px))] px-4 pt-[calc(1rem+env(safe-area-inset-top,0px))]">
      {/* Header com botão Voltar */}
      <div className="flex items-center justify-between">
        <button 
          onClick={onBack}
          className="p-2 hover:bg-military-800 rounded-lg flex items-center gap-2 group transition-colors"
        >
          <ChevronLeft className="w-5 h-5 group-hover:-translate-x-1 transition-transform" />
          <span className="font-bold text-sm uppercase tracking-tight">Voltar</span>
        </button>
      </div>

      <div className="text-center space-y-1 py-4">
        <h1 className="text-2xl font-black text-military-100 uppercase tracking-tighter">SISTEMA DE CUBAGEM</h1>
      </div>

      {saveError && (
        <div role="alert" className="bg-red-950/95 text-white border border-red-500 px-4 py-3 rounded-2xl shadow-2xl flex items-start gap-3">
          <AlertTriangle size={18} className="text-red-400 shrink-0 mt-0.5" />
          <p className="text-xs font-bold leading-snug flex-1">{saveError}</p>
          <button
            onClick={() => setSaveError(null)}
            className="p-1 bg-white/10 hover:bg-white/20 rounded-full shrink-0 cursor-pointer"
            title="Fechar aviso"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Tabs */}
      <div className="flex bg-military-800 p-1 rounded-full border border-military-750 shadow-sm">
        <button 
          onClick={() => { setActiveTab('tora'); setFieldErrors({}); }}
          className={`flex-1 flex items-center justify-center gap-2 py-3.5 rounded-full text-xs font-black uppercase tracking-tight transition-all ${activeTab === 'tora' ? 'bg-military-600 text-white shadow-md' : 'text-military-400 hover:text-military-200'}`}
        >
          <Trees size={16} /> Cubagem em Tora
        </button>
        <button 
          onClick={() => { setActiveTab('bloco'); setFieldErrors({}); }}
          className={`flex-1 flex items-center justify-center gap-2 py-3.5 rounded-full text-xs font-black uppercase tracking-tight transition-all ${activeTab === 'bloco' ? 'bg-military-600 text-white shadow-md' : 'text-military-400 hover:text-military-200'}`}
        >
          <LayoutGrid size={16} /> Blocos / Serrada
        </button>
      </div>

      {/* Form Section */}
      <div className="bg-military-800 rounded-3xl p-6 border border-military-700 shadow-2xl space-y-6">
        <div className="space-y-2">
          <label className="text-[10px] font-black text-military-400 uppercase tracking-[0.2em] px-1">Espécie da Madeira</label>
          <input 
            type="text" value={species} onChange={e => setSpecies(e.target.value)}
            className="w-full bg-military-900 border border-military-700 rounded-2xl px-5 py-4 text-military-100 focus:outline-none focus:border-military-500 transition-colors"
            placeholder="Ex: Ipê, Mogno, Cedro..."
          />
          <p className="text-[11px] text-military-400 px-1">A espécie é mantida entre lançamentos — apague ou troque quando mudar a madeira.</p>
        </div>

        {activeTab === 'tora' ? (
          <>
            <NumericField
              label="Comprimento da Tora (m)"
              unit="m"
              value={lengthTora}
              onChange={v => { setLengthTora(v); clearFieldError('length'); }}
              error={fieldErrors.length}
              placeholder="Ex: 5,40"
            />
            <div className="grid grid-cols-2 gap-4">
              <NumericField
                label="D1 (Topo cm)"
              unit="cm"
                value={d1}
                onChange={v => { setD1(v); clearFieldError('d1'); }}
                error={fieldErrors.d1}
                placeholder="Ex: 45"
              />
              <NumericField
                label="D2 (Topo cm)"
              unit="cm"
                value={d2}
                onChange={v => { setD2(v); clearFieldError('d2'); }}
                error={fieldErrors.d2}
                placeholder="Ex: 43"
              />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <NumericField
                label="D3 (Base cm)"
              unit="cm"
                value={d3}
                onChange={v => { setD3(v); clearFieldError('d3'); }}
                error={fieldErrors.d3}
                placeholder="Ex: 58"
              />
              <NumericField
                label="D4 (Base cm)"
              unit="cm"
                value={d4}
                onChange={v => { setD4(v); clearFieldError('d4'); }}
                error={fieldErrors.d4}
                placeholder="Ex: 56"
              />
            </div>
            {toraPreview !== null && (
              <div className="flex items-center justify-between gap-3">
                <span className="text-[10px] font-black uppercase tracking-widest text-military-400">
                  Prévia (Smalian)
                  <span className="block normal-case tracking-normal font-bold text-military-500 mt-0.5">
                    Topo médio {toraMeanDiameters(toraCheck.values.d1!, toraCheck.values.d2!, toraCheck.values.d3!, toraCheck.values.d4!).dTop.toFixed(1)} cm • Base média {toraMeanDiameters(toraCheck.values.d1!, toraCheck.values.d2!, toraCheck.values.d3!, toraCheck.values.d4!).dBase.toFixed(1)} cm
                  </span>
                </span>
                <span className="w-24 h-24 shrink-0 rounded-full border-4 border-emerald-500/70 bg-emerald-50 flex flex-col items-center justify-center text-center">
                  <span className="text-base font-bold font-mono text-military-300 leading-none">{toraPreview.toFixed(4)}</span>
                  <span className="text-[10px] font-black uppercase tracking-widest text-emerald-700 mt-1">m³</span>
                </span>
              </div>
            )}
            <button
              onClick={handleAddTora}
              className="w-full bg-military-600 hover:bg-military-500 text-white font-black py-5 rounded-2xl shadow-xl transition-all active:scale-[0.98] uppercase text-sm tracking-widest cursor-pointer"
            >
              Adicionar à Lista
            </button>
          </>
        ) : (
          <>
            <NumericField
              label="Comprimento (m)"
              unit="m"
              value={lengthBloco}
              onChange={v => { setLengthBloco(v); clearFieldError('length'); }}
              error={fieldErrors.length}
              placeholder="Ex: 4,00"
            />
            <NumericField
              label="Largura (m)"
              unit="m"
              value={widthBloco}
              onChange={v => { setWidthBloco(v); clearFieldError('width'); }}
              error={fieldErrors.width}
              placeholder="Ex: 0,30"
            />
            <NumericField
              label="Altura (m)"
              unit="m"
              value={heightBloco}
              onChange={v => { setHeightBloco(v); clearFieldError('height'); }}
              error={fieldErrors.height}
              placeholder="Ex: 0,25"
            />
            {blocoPreview !== null && (
              <div className="flex items-center justify-between gap-3">
                <span className="text-[10px] font-black uppercase tracking-widest text-military-400">Prévia do volume</span>
                <span className="w-24 h-24 shrink-0 rounded-full border-4 border-emerald-500/70 bg-emerald-50 flex flex-col items-center justify-center text-center">
                  <span className="text-base font-bold font-mono text-military-300 leading-none">{blocoPreview.toFixed(4)}</span>
                  <span className="text-[10px] font-black uppercase tracking-widest text-emerald-700 mt-1">m³</span>
                </span>
              </div>
            )}
            <button
              onClick={handleAddBloco}
              className="w-full bg-military-600 hover:bg-military-500 text-white font-black py-5 rounded-2xl shadow-xl transition-all active:scale-[0.98] uppercase text-sm tracking-widest cursor-pointer"
            >
              Adicionar à Lista
            </button>
          </>
        )}
      </div>

      {/* Totals Section (Moved up) */}
      {filteredEntries.length > 0 && (
        <div className="bg-military-800 rounded-3xl p-6 border border-military-700 shadow-2xl space-y-4 relative overflow-hidden">
           <div className="flex justify-between items-center mb-1">
             <span className="text-[10px] font-black uppercase tracking-widest text-military-400">Resumo da Seleção ({selectedEntries.length} itens)</span>
           </div>
           
           <div className="flex flex-col p-3 bg-military-900/50 rounded-xl border border-military-700/50 gap-1.5 shadow-inner">
              <div className="flex justify-between items-baseline">
                 <span className="text-xs font-black uppercase tracking-widest text-military-400">Volume Total:</span>
                 <span className="text-2xl font-bold font-mono text-military-100">{totalVolume.toFixed(4)} m³</span>
              </div>
              {activeTab === 'tora' && (
                <div className="text-[8.5px] font-bold text-military-400 uppercase font-mono tracking-wider text-right border-t border-military-700/30 pt-1 mt-1 flex items-center justify-end gap-1 select-none">
                  <Info size={10} className="text-military-450" />
                  <span>Método de Cálculo: Smalian</span>
                </div>
              )}
           </div>

           <div className="space-y-3 pt-2">
             <div className="flex justify-between items-center px-2">
                <span className="text-[10px] font-black uppercase tracking-tighter text-military-400">Total com Desconto (10%):</span>
                <span className="text-lg font-bold font-mono text-military-100">{volumeWithDiscount(totalVolume, 10).toFixed(4)} m³</span>
             </div>
             
             <div className="flex justify-between items-start px-2">
                <div className="flex flex-col">
                  <span className="text-[10px] font-black uppercase tracking-tighter text-military-400">Total com Desconto (30%):</span>
                  <div className="flex items-center gap-1 opacity-60">
                    <Info size={10} className="text-military-450" />
                    <span className="text-[7px] uppercase font-bold text-military-450 tracking-tighter">Resol. CONAMA 411/09, ART 9º, § 7</span>
                  </div>
                </div>
                <span className="text-lg font-bold font-mono text-military-100">{volumeWithDiscount(totalVolume, 30).toFixed(4)} m³</span>
             </div>
           </div>
        </div>
      )}

      {/* History List */}
      <div className="bg-military-800 rounded-3xl overflow-hidden border border-military-700 shadow-2xl">
        <div className="bg-military-700/30 px-6 py-4 flex items-center gap-2 border-b border-military-700">
           <ClipboardList className="w-4 h-4 text-military-400" />
           <h2 className="text-[10px] font-black uppercase tracking-widest text-military-300 flex-1">
             Histórico {activeTab === 'tora' ? 'de Toras' : 'de Blocos (Madeira Serrada)'}
           </h2>
           {entries.length > 0 && (
             <button
               onClick={handleExportMedidas}
               className="flex items-center gap-1.5 px-3 py-2 rounded-full bg-emerald-600 hover:bg-emerald-500 text-white text-[10px] font-black uppercase tracking-wider transition-all active:scale-95 cursor-pointer"
             >
               <Download size={13} /> Exportar Medidas
             </button>
           )}
        </div>
        <div className="max-h-[400px] overflow-y-auto">
          {filteredEntries.length === 0 ? (
            <div className="p-10 text-center text-military-500 text-xs font-mono uppercase tracking-widest opacity-50">Nenhum registro</div>
          ) : (
            (Object.entries(groupedEntries) as [string, WoodEntry[]][]).map(([date, items]) => (
              <div key={date} className="relative">
                <div className="sticky top-0 bg-military-800/90 backdrop-blur-sm px-6 py-2 border-y border-military-700/50 z-10">
                  <span className="text-[9px] font-black uppercase tracking-widest text-military-400">{getDayLabel(date)}</span>
                </div>
                <div className="divide-y divide-military-700/50">
                  {items.map((item, idx) => (
                    <div key={item.id} className="p-4 flex justify-between items-center gap-4 group transition-colors hover:bg-military-700/20">
                      <div className="flex items-center gap-4 flex-1 min-w-0">
                        {/* Selection Checkbox */}
                        <div className="flex items-center flex-shrink-0">
                          <input 
                            type="checkbox"
                            checked={item.selected}
                            onChange={() => toggleSelection(item.id)}
                            className="w-5 h-5 rounded border-military-600 bg-military-900 text-military-500 focus:ring-military-500 cursor-pointer"
                          />
                        </div>

                        {item.type === 'tora' ? (
                          <div className="flex flex-col text-left flex-1 min-w-0">
                            <div className="flex items-center gap-2 mb-1 flex-wrap">
                              <span className="text-[10px] font-bold text-military-400 uppercase tracking-tighter">
                                {new Date(item.createdAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
                              </span>
                              <span className="text-xs font-black text-military-100 uppercase truncate max-w-[150px]">{item.species}</span>
                              <span className="px-1.5 py-0.5 border border-military-700 bg-military-900/50 text-[8px] font-mono text-military-300 uppercase rounded font-bold font-mono">
                                Tora
                              </span>
                            </div>
                            
                            {item.length !== undefined && item.d1 !== undefined ? (
                              <div className="text-[11px] font-mono text-military-300 space-y-1 bg-military-900/30 p-2.5 rounded-xl border border-military-750/30 mt-1">
                                <div>
                                  <span className="font-bold text-military-450 uppercase">Comp:</span>{' '}
                                  <span className="text-military-100 font-extrabold">{item.length.toFixed(2)}m</span>
                                </div>
                                <div className="grid grid-cols-12 gap-x-2 items-baseline">
                                  <div className="col-span-4">
                                    <span className="font-bold text-military-450">D1:</span>{' '}
                                    <span className="text-military-100">{item.d1}cm</span>
                                  </div>
                                  <div className="col-span-4">
                                    <span className="font-bold text-military-450">D2:</span>{' '}
                                    <span className="text-military-100">{item.d2}cm</span>
                                  </div>
                                  <div className="col-span-4 text-right">
                                    <span className="font-bold text-military-450 uppercase text-[9px]">Total:</span>{' '}
                                    <span className="text-military-100 font-extrabold">{item.volume.toFixed(4)} m³</span>
                                  </div>
                                </div>
                                <div className="grid grid-cols-12 gap-x-2 items-baseline">
                                  <div className="col-span-4">
                                    <span className="font-bold text-military-450">D3:</span>{' '}
                                    <span className="text-military-100">{item.d3}cm</span>
                                  </div>
                                  <div className="col-span-4">
                                    <span className="font-bold text-military-450">D4:</span>{' '}
                                    <span className="text-military-100">{item.d4}cm</span>
                                  </div>
                                  <div className="col-span-4 text-right text-[8px] text-military-500 font-bold tracking-tight">
                                    M. Smalian
                                  </div>
                                </div>
                              </div>
                            ) : (
                              <span className="text-xs font-mono text-military-100 mt-1 block">{item.details}</span>
                            )}
                          </div>
                        ) : (
                          <div className="flex flex-col text-left flex-1 min-w-0">
                            <div className="flex items-center gap-2 mb-1 flex-wrap">
                              <span className="text-[10px] font-bold text-military-400 uppercase tracking-tighter">
                                {new Date(item.createdAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
                              </span>
                              <span className="text-xs font-black text-military-100 uppercase truncate max-w-[150px]">{item.species}</span>
                              <span className="px-1.5 py-0.5 border border-military-700 bg-military-900/50 text-[8px] font-mono text-military-300 uppercase rounded font-bold font-mono">
                                Bloco
                              </span>
                            </div>
                            
                            {item.length !== undefined && item.width !== undefined ? (
                              <div className="text-[11px] font-mono text-military-300 space-y-1 bg-military-900/30 p-2.5 rounded-xl border border-military-750/30 mt-1">
                                <div>
                                  <span className="font-bold text-military-450 uppercase">Comp:</span>{' '}
                                  <span className="text-military-100 font-extrabold">{item.length.toFixed(2)}m</span>
                                </div>
                                <div className="grid grid-cols-12 gap-x-2 items-baseline">
                                  <div className="col-span-4">
                                    <span className="font-bold text-military-450">Larg:</span>{' '}
                                    <span className="text-military-100">{item.width.toFixed(2)}m</span>
                                  </div>
                                  <div className="col-span-4">
                                    <span className="font-bold text-military-450">Alt:</span>{' '}
                                    <span className="text-military-100">{item.height ? item.height.toFixed(2) : ''}m</span>
                                  </div>
                                  <div className="col-span-4 text-right">
                                    <span className="font-bold text-military-450 uppercase text-[9px]">Total:</span>{' '}
                                    <span className="text-military-100 font-extrabold">{item.volume.toFixed(4)} m³</span>
                                  </div>
                                </div>
                              </div>
                            ) : (
                              <span className="text-xs font-mono text-military-100 mt-1 block">{item.details}</span>
                            )}
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-4 flex-shrink-0">
                        {item.length === undefined && (
                          <span className="font-mono font-extrabold text-military-100 whitespace-nowrap">{item.volume.toFixed(4)} m³</span>
                        )}
                        <button 
                          onClick={() => setEntries(entries.filter(e => e.id !== item.id))} 
                          className="text-military-500 hover:text-red-400 p-2 hover:bg-red-400/10 rounded-xl transition-all cursor-pointer"
                        >
                          <Trash2 size={16} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
