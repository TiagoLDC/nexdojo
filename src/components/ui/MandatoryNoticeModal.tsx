import React from 'react';
import { Modal } from './Modal';
import { Button } from './Button';

interface MandatoryNoticeModalProps {
  /** Tipo do aviso, em destaque acima do título (ex: "Comunicado") */
  label: string;
  title: string;
  content: React.ReactNode;
  icon: React.ReactNode;
  confirmLabel: string;
  /** Texto do rodapé quando há outros avisos na fila */
  remainingText?: string;
  isConfirming: boolean;
  onConfirm: () => void;
}

/**
 * Aviso que o usuário é obrigado a ver: não fecha no fundo nem no ESC, só pelo botão que
 * confirma a leitura. Usado pelos Comunicados e pelos avisos de sugestão.
 */
export const MandatoryNoticeModal: React.FC<MandatoryNoticeModalProps> = ({
  label, title, content, icon, confirmLabel, remainingText, isConfirming, onConfirm,
}) => (
  <Modal
    open
    onClose={() => {}}
    closeOnBackdrop={false}
    closeOnEsc={false}
    size="md"
    footer={
      <Button onClick={onConfirm} loading={isConfirming} className="w-full sm:w-auto">
        {confirmLabel}
      </Button>
    }
  >
    <div className="flex items-start gap-3 mb-3">
      <div className="bg-gradient-to-br from-indigo-600 to-indigo-700 p-2.5 rounded-2xl text-white shadow-lg shadow-indigo-600/20 shrink-0">
        {icon}
      </div>
      <div className="min-w-0">
        <p className="text-[9px] font-black text-indigo-500 uppercase tracking-[0.2em] leading-none mb-1">{label}</p>
        <h2 className="text-lg font-black text-slate-800 dark:text-white tracking-tight leading-snug break-words">
          {title}
        </h2>
      </div>
    </div>
    <div className="text-sm text-slate-600 dark:text-slate-300 whitespace-pre-wrap break-words leading-relaxed">
      {content}
    </div>
    {remainingText && (
      <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mt-4">{remainingText}</p>
    )}
  </Modal>
);
