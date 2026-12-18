/**
 * Aprobación automática de KYC: SOLO desarrollo/demo. En producción se ignora aunque la variable
 * de entorno esté definida (un valor olvidado dejaría a cualquiera saltarse la verificación de identidad).
 */
export function autoApproveKyc(): boolean {
  return process.env.AUTO_APPROVE_KYC === 'true' && process.env.NODE_ENV !== 'production';
}
