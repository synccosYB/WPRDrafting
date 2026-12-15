import { Client } from '@replit/object-storage';

export type PlanStorage = {
  read(key: string): Promise<Buffer | null>;
  write(key: string, data: Buffer): Promise<void>;
  remove(key: string): Promise<void>;
};

export function replitPlanStorage(bucketId: string): PlanStorage {
  const client = new Client({ bucketId });
  return {
    async read(key) {
      const result = await client.downloadAsBytes(key);
      if (result.ok) return result.value[0];
      if (result.error.statusCode === 404) return null;
      throw new Error('Plan storage read failed');
    },
    async write(key, data) {
      const result = await client.uploadFromBytes(key, data, { compress: false });
      if (!result.ok) throw new Error('Plan storage write failed');
    },
    async remove(key) {
      const result = await client.delete(key, { ignoreNotFound: true });
      if (!result.ok) throw new Error('Plan storage cleanup failed');
    },
  };
}
