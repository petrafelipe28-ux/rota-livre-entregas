import type { Delivery } from '@/lib/types';
import { displayBrl } from '@/lib/delivery-display';
import { DeliveryStatus } from './ui';

export default function DeliveryInformation({ delivery }: { delivery: Delivery }) {
  return (
    <div className="delivery-information">
      <p className="delivery-address">{delivery.address}</p>
      <p>{delivery.district || 'Bairro não informado'} · {delivery.city}/{delivery.state} · {delivery.postal_code ? `CEP ${delivery.postal_code.replace(/^(\d{5})(\d{3})$/, '$1-$2')}` : 'CEP não informado'}</p>
      <dl>
        <div><dt>Pedido</dt><dd>{delivery.order_number || '—'}</dd></div>
        <div><dt>NF</dt><dd>{delivery.invoice_number || '—'}</dd></div>
        <div><dt>Volumes</dt><dd>{delivery.volumes ?? '—'}</dd></div>
        <div><dt>Valor da NF</dt><dd>{displayBrl(delivery.invoice_amount)}</dd></div>
        <div><dt>Valor do pedido</dt><dd>{displayBrl(delivery.order_amount)}</dd></div>
      </dl>
      <DeliveryStatus status={delivery.status} />
    </div>
  );
}
