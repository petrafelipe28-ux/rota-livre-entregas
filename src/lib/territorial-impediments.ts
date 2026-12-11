// Motivos reais do motor; não inferir um impedimento a partir da interface.
export const territorialImpedimentLabels: Record<string,string> = {
  no_responsible:'Rota sem responsáveis',
  unlinked_driver:'Motorista sem vínculo ativo',
  ambiguous_driver:'Nome de motorista ambíguo',
  inactive_driver:'Motorista inativo',
  driver_unavailable:'Motorista indisponível',
  availability_not_configured:'Disponibilidade não configurada',
  manual_driver_not_eligible:'Motorista escolhido fora dos candidatos elegíveis',
  volume_capacity:'Limite de volumes excedido',
  weight_capacity:'Limite de peso excedido',
  unknown_volumes:'Volumes ausentes no pedido ou na carga existente',
  unknown_weight:'Peso ausente no pedido ou na carga existente',
  unknown_invoice_amount:'Valor da nota fiscal ausente',
  financial_order_limit:'Valor do pedido excede o limite financeiro por saída',
  risk:'CEP RISCO: revisão administrativa',
  route_conflict:'Conflito entre rotas',
  invalid_route:'Rota territorial inválida',
  invalid_cep:'CEP inválido',
  no_coverage:'CEP sem cobertura',
  unverified_address:'Endereço não conferido',
  address_conflict:'Divergência de endereço',
  unverified_area:'Área de entrega não conferida',
  ambiguous:'Coberturas ambíguas',
  cep_driver_review:'Revisão territorial necessária',
  territorial_review:'Revisão territorial necessária',
};
export function territorialImpediments(decision: {reason?:string;impediments?:unknown}): string[] {
  const reasons=Array.isArray(decision.impediments) ? decision.impediments.filter((item):item is string=>typeof item==='string' && item.length>0) : [];
  return [...new Set(reasons.length ? reasons : [decision.reason ?? 'territorial_review'])];
}
export function territorialImpedimentLabel(reason:string): string {
  return Object.prototype.hasOwnProperty.call(territorialImpedimentLabels,reason) ? territorialImpedimentLabels[reason] : 'Revisão necessária ('+reason+')';
}
