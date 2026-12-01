/** Где лежат свои фото привычек (вне базы, в базе только ключ) — как обложки книг */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../../../../', import.meta.url));
export const PHOTOS = () => process.env.HABIT_PHOTOS_DIR || path.join(ROOT, 'data', 'habit-photos');
