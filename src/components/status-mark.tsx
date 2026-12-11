import type { CSSProperties } from 'react';
import styles from './status-mark.module.css';
import TruckLoader from './truck-loader';

type Status = 'idle' | 'loading' | 'success' | 'error' | 'warning' | 'progress';
type Props = {
  status: Status;
  size?: number;
  className?: string;
} & ({ decorative: true; label?: never } | { decorative?: false; label: string }) &
  ({ status: 'progress'; progress: number } | { status: Exclude<Status, 'progress'>; progress?: never });

export default function StatusMark(props: Props) {
  const { status, size = 20, className, decorative, label } = props;
  const progress = status === 'progress' && Number.isFinite(props.progress)
    ? Math.min(1, Math.max(0, props.progress)) : 0;
  const accessible = decorative ? { 'aria-hidden': true as const } : status === 'progress'
    ? { role: 'progressbar', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(progress * 100) }
    : { role: 'img', 'aria-label': label };

  if (status === 'loading') return <TruckLoader width={Math.max(32,size*2)} decorative={decorative} label={label} />;

  return (
    <svg {...accessible} className={[styles.mark, className].filter(Boolean).join(' ')}
      data-status={status} width={size} height={size} viewBox="0 0 24 24"
      style={{ '--status-progress': progress } as CSSProperties}>
      <circle className={styles.track} cx="12" cy="12" r="9" />
      <circle className={styles.ring} cx="12" cy="12" r="9" pathLength="100" />
      <path className={styles.check} d="M7.5 12.25 10.5 15.25 16.75 8.75" pathLength="1" />
      <path className={styles.cross} d="M8.5 8.5 15.5 15.5 M15.5 8.5 8.5 15.5" pathLength="1" />
      <path className={styles.warning} d="M12 7.5v5.5 M12 16.5h.01" pathLength="1" />
    </svg>
  );
}
