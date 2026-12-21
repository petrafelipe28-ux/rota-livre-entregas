import { z } from 'zod';

// A ausência de registros não prova ausência de ataques nem cobertura do provedor.
const count=z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const securityHealthSchema=z.object({
  observed_at:z.string().datetime({offset:true}),
  auth_records_24h:count,
  login_records_24h:count,
  mfa_verification_records_24h:count,
  recovery_records_24h:count,
  account_changes_24h:count,
  session_records:count,
  cutoff_session_records:count,
  pending_manager_factors:count,
}).strict();
export type SecurityHealth=z.infer<typeof securityHealthSchema>;
