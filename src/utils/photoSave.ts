// Lógica pura do salvamento da foto capturada (Foto Georreferenciada).
// Capturar NUNCA compartilha nem baixa: só salva na galeria interna do
// aplicativo e, no APK Android, também na galeria pública do aparelho.
// Compartilhar/baixar continuam sendo ações explícitas dos botões da galeria.

export type PublicGalleryStatus =
  /** Salvou na galeria pública do aparelho (APK Android). */
  | 'saved'
  /** Tentou salvar na galeria pública e falhou (APK Android). */
  | 'failed'
  /** Web/PWA: não há galeria pública acessível; só a interna. */
  | 'not-applicable';

export interface CaptureSaveOutcome {
  toast: string;
  /** Aviso visível quando algo não salvou; null quando está tudo salvo. */
  warning: string | null;
}

export function captureSaveOutcome(input: {
  internalSaved: boolean;
  publicStatus: PublicGalleryStatus;
}): CaptureSaveOutcome {
  const { internalSaved, publicStatus } = input;

  if (internalSaved && publicStatus === 'saved') {
    return { toast: 'Foto salva na galeria', warning: null };
  }
  if (internalSaved && publicStatus === 'not-applicable') {
    return { toast: 'Foto salva na galeria do aplicativo', warning: null };
  }
  if (internalSaved && publicStatus === 'failed') {
    return {
      toast: 'Foto salva no aplicativo',
      warning:
        'Não foi possível salvar a foto na galeria do aparelho. Ela ficou salva na galeria do aplicativo — ' +
        'para guardar fora dele, abra a galeria e use Compartilhar ou Baixar Foto. Você pode continuar fotografando.',
    };
  }
  if (!internalSaved && publicStatus === 'saved') {
    return {
      toast: 'Foto salva na galeria do aparelho',
      warning:
        'A foto foi salva na galeria do aparelho, mas NÃO ficou na galeria do aplicativo ' +
        '(armazenamento cheio ou indisponível).',
    };
  }
  return {
    toast: 'Foto capturada — não salva!',
    warning:
      'A foto foi capturada, mas NÃO ficou salva nem na galeria do aplicativo nem na galeria do aparelho. ' +
      'Abra a galeria agora e use Compartilhar ou Baixar Foto para não perdê-la.',
  };
}

/** Nome do arquivo da foto na galeria do aparelho (único por captura). */
export function photoFilename(capturedAtMs: number): string {
  return `FOTO_GEORREFERENCIADA_${capturedAtMs}.jpeg`;
}
