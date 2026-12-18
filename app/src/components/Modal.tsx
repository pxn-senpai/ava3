import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useSettings } from '../settings';

interface Props {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  /** A wider window, for pages with a side menu such as settings. */
  wide?: boolean;
  /** Liquid glass window, like the home page cards. */
  glass?: boolean;
}

export function Modal({ title, onClose, children, footer, wide, glass }: Props) {
  const { t } = useSettings();
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    // Put the cursor in the first field so you can start typing right away.
    boxRef.current?.querySelector<HTMLElement>('input, select, button')?.focus();
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Drawn on the page body, not inside the screen that opened it: a screen with an entry animation
  // would otherwise shift the dialog and its backdrop.
  return createPortal(
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal${wide ? ' wide' : ''}${glass ? ' modal-glass' : ''}`} role="dialog" aria-modal="true" aria-label={title} ref={boxRef}>
        <header className="modal-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label={t('closeLabel')}>
            <X size={18} />
          </button>
        </header>
        <div className="modal-body">{children}</div>
        {footer && <footer className="modal-foot">{footer}</footer>}
      </div>
    </div>,
    document.body,
  );
}
