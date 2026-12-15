import { handle } from '../lib/http.mjs';
export default function exchange(req, res) { return handle('host', req, res); }
