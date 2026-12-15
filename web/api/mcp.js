import { handle } from '../lib/http.mjs';
export default function mcp(req, res) { return handle('guest', req, res); }
