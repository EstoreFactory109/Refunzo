import { customType } from 'drizzle-orm/mysql-core';

/** C# byte[] <-> Node Buffer (mysql2 returns Buffer for binary columns). */
export const varbinaryBuffer = customType<{ data: Buffer; driverData: Buffer; config: { length: number } }>({
  dataType: (config) => `varbinary(${config?.length ?? 2000})`,
});
export const longblobBuffer = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => 'longblob',
});
