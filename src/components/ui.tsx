'use client';
import {
  X,
  LoaderCircle,
  Route as RouteIcon,
  ArrowUpRight,
} from 'lucide-react';
import { useEffect, useRef } from 'react';
export function Logo({ light = false }: { light?: boolean }) {
  return (
    <div className={'logo ' + (light ? 'light' : '')}>
      <span className="logo-symbol">
        <RouteIcon size={25} />
      </span>
      <span>
        rota<span className="logo-thin">livre</span>
        <small>GESTÃO DE ENTREGAS</small>
      </span>
    </div>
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
    ref.current?.showModal();
    return () => ref.current?.close();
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
      <LoaderCircle size={18} className="spin" /> Aguarde…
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
