import { config } from 'dotenv';
import { DataSource } from 'typeorm';

import { paymentDatabaseOptions } from './database.options';

// Cùng thứ tự với ConfigModule của app: file đầu tiên thắng, biến môi trường thật thắng cả hai.
config({ path: ['../.env', '.env'], quiet: true });

export default new DataSource(paymentDatabaseOptions());
