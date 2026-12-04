export const PROCUREMENT_DATABASE = 'qorvenz_procurement_test';

/** Must run before connecting or constructing the app. No fallback to .env targets. */
export function assertProcurementTestSettings(settings: Record<string,string|undefined>, configured: string): void {
  if (settings.NODE_ENV !== 'test' || settings.PROCUREMENT_INTEGRATION !== '1' ||
      settings.PROCUREMENT_INTEGRATION_APPROVED !== 'YES_DISPOSABLE_DATABASE' ||
      settings.DB_NAME !== PROCUREMENT_DATABASE || configured !== PROCUREMENT_DATABASE) {
    throw new Error('Procurement integration requires separately approved qorvenz_procurement_test and explicit opt-in.');
  }
}

export async function assertProcurementTestIdentity(client: {query(sql:string):Promise<{rows:{database_name:string}[]}>}): Promise<void> {
  const result = await client.query('SELECT current_database() AS database_name');
  if (result.rows.length !== 1 || result.rows[0].database_name !== PROCUREMENT_DATABASE) {
    throw new Error('Refusing database writes: connected database is not qorvenz_procurement_test.');
  }
}
