'use client';
import {
  X,
  Route as RouteIcon,
  ArrowUpRight,
  CheckCircle2,
  CircleAlert,
  Clock3,
  CalendarClock,
  Truck,
} from 'lucide-react';
import { createContext, useContext, useEffect, useId, useRef } from 'react';
import Image from 'next/image';
import { statusLabel, type Status } from '@/lib/types';
import TruckLoader from './truck-loader';

export function Logo({ light = false, full = false }: { light?: boolean; full?: boolean }) {
  return (
    <div className={`logo${light ? ' light' : ''}${full ? ' logo-full' : ''}`}>
      <span className={full ? 'logo-wordmark' : 'logo-symbol'}>
        <Image
          src={full ? '/grupo-petra.png' : '/grupo-petra-simbolo.png'}
          alt={full ? 'Grupo Petra' : ''}
          width={full ? 123 : 38}
          height={32}
          unoptimized
        />
      </span>
      <span>
        Rotas
        {!full && <small>Grupo Petra</small>}
      </span>
    </div>
  );
}

const statusIcons = {
  pending: Clock3,
  in_progress: Truck,
  delivered: CheckCircle2,
  failed: CircleAlert,
  rescheduled: CalendarClock,
};

export function DeliveryStatus({ status }: { status: Status }) {
  const Icon = statusIcons[status] ?? Clock3;
  return (
    <span className={`status-pill ${status}`}>
      <Icon size={13} aria-hidden="true" />
      {statusLabel[status] ?? 'Status indisponível'}
    </span>
  );
}
const ModalCloseContext = createContext<(() => void) | null>(null);
export function ModalClose({ children, disabled }: { children: React.ReactNode; disabled?: boolean }) {
  const close = useContext(ModalCloseContext);
  return <button type="button" className="btn secondary" onClick={close ?? undefined} disabled={disabled}>{children}</button>;
}
export function Modal({
  title,
  children,
  onClose,
}: {
  title: string;
  children: React.ReactNode;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const closing = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    let nextFrame = 0;
    const frame = requestAnimationFrame(() => { nextFrame = requestAnimationFrame(() => dialog?.classList.add('is-open')); });
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(nextFrame);
      if (timer.current) clearTimeout(timer.current);
      dialog?.close();
    };
  }, []);
  function close() {
    const dialog = ref.current;
    if (!dialog || closing.current) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      onClose();
      return;
    }
    closing.current = true;
    dialog.classList.remove('is-open');
    dialog.classList.add('is-closing');
    timer.current = setTimeout(() => {
      onClose();
      requestAnimationFrame(() => {
        if (dialog.isConnected) {
          dialog.classList.remove('is-closing');
          dialog.classList.add('is-open');
          closing.current = false;
        }
      });
    }, 150);
  }
  return (
    <dialog
      ref={ref}
      className="modal t-modal"
      aria-labelledby={titleId}
      onCancel={(e) => { e.preventDefault(); close(); }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="modal-head">
        <h2 id={titleId}>{title}</h2>
        <button
          className="icon-btn"
          aria-label="Fechar janela"
          onClick={close}
        >
          <X size={20} />
        </button>
      </div>
      <div className="modal-body"><ModalCloseContext.Provider value={close}>{children}</ModalCloseContext.Provider></div>
    </dialog>
  );
}
export function Busy({ full = false, label = 'Aguarde…' }: { full?: boolean; label?: string } = {}) {
  return (
    <span className={full ? 'loading loading-full' : 'loading'} role="status">
      <TruckLoader width={full ? 200 : 48} decorative /> {label}
    </span>
  );
}
export function Empty({
  title,
  text,
  action,
}: {
  title: string;
  text: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="empty">
      <span className="empty-icon">
        <RouteIcon size={34} />
      </span>
      <h3>{title}</h3>
      <p>{text}</p>
      {action}
    </div>
  );
}
export function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}
export function ExternalLabel() {
  return <ArrowUpRight size={16} />;
}
