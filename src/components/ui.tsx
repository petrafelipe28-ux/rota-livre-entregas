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
import { useEffect, useRef } from 'react';
import Image from 'next/image';
import { statusLabel, type Status } from '@/lib/types';
import StatusMark from './status-mark';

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
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="modal"
      onCancel={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-head">
        <h2>{title}</h2>
        <button
          className="icon-btn"
          aria-label="Fechar janela"
          onClick={onClose}
        >
          <X size={20} />
        </button>
      </div>
      <div className="modal-body">{children}</div>
    </dialog>
  );
}
export function Busy() {
  return (
    <span className="loading">
      <StatusMark status="loading" size={18} decorative /> Aguarde…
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
