# Lo que ve la web que compara las tres estrategias de MetaTrader (src/metatrader.html).
# juntar()    lee de MetaTrader las operaciones de cada estrategia (cada una se reconoce por su número mágico)
# publicar()  lo guarda como mt5.json en la rama "mt5-datos" del repositorio (rama aparte: no toca el código ni los otros bots)
# No publica ni el número de cuenta, ni el nombre, ni el servidor, ni el saldo: solo las operaciones de la demo.
# A mano, para verlo en este PC (solo lee, no opera):  .venv_mt5\Scripts\python src\mt5_datos.py mt5.json
import base64, json, os, sys, threading, time, urllib.error, urllib.request, datetime as dt
from zoneinfo import ZoneInfo

DESDE = 1797811200    # 21-12-2026: el primer día en la nube
RAMA, FICHERO = 'mt5-datos', 'mt5.json'
NY = ZoneInfo('America/New_York')

def a_utc(srv):
    """El reloj del servidor va siempre 7 horas por delante de Nueva York."""
    return int(srv - (dt.datetime.fromtimestamp(srv - 5 * 3600, NY).utcoffset().total_seconds() + 7 * 3600))

def juntar(mt5, estrategias):
    por_magia = {e['magia']: e for e in estrategias}
    ds = mt5.history_deals_get(dt.datetime.fromtimestamp(DESDE, dt.UTC), dt.datetime.fromtimestamp(time.time() + 2 * 86400, dt.UTC)) or []
    grupos = {}
    for d in sorted(ds, key=lambda d: d.time):
        if d.magic in por_magia or d.position_id in grupos: grupos.setdefault(d.position_id, []).append(d)
    def riesgo(e, compra, vol, entrada, stop):
        x = mt5.order_calc_profit(mt5.ORDER_TYPE_BUY if compra else mt5.ORDER_TYPE_SELL, e['simbolo'], vol, entrada, stop) if stop else None
        return abs(x) if x else None
    ops, abiertas = [], []
    vivas = {p.ticket: p for p in (mt5.positions_get() or []) if p.magic in por_magia}
    for pid, g in grupos.items():
        ent = [d for d in g if d.entry == mt5.DEAL_ENTRY_IN]; sal = [d for d in g if d.entry != mt5.DEAL_ENTRY_IN]
        if not ent or not sal or pid in vivas: continue
        d = ent[0]; e = por_magia.get(d.magic)
        if not e: continue
        compra = d.type == mt5.DEAL_TYPE_BUY; eur = sum(x.profit + x.commission + x.swap + x.fee for x in g)
        orden = next((o for o in (mt5.history_orders_get(position=pid) or []) if o.ticket == d.order), None)
        vol = sal[-1].volume  # lo que quedaba dentro al final (al entrar tarde se recorta la cantidad para no arriesgar más del 1 %)
        rg = riesgo(e, compra, vol, d.price, orden.sl if orden else 0)
        ops.append({'e': e['id'], 'n': pid, 'compra': compra, 'entra': d.price, 'sale': sal[-1].price, 't0': a_utc(d.time), 't1': a_utc(sal[-1].time), 'eur': round(eur, 2), 'r': round(eur / rg, 3) if rg else None,
                    'motivo': {mt5.DEAL_REASON_SL: 'stop', mt5.DEAL_REASON_TP: 'objetivo'}.get(sal[-1].reason, 'hora')})
    for p in vivas.values():
        e = por_magia[p.magic]; compra = p.type == mt5.POSITION_TYPE_BUY; eur = p.profit + p.swap; rg = riesgo(e, compra, p.volume, p.price_open, p.sl)
        abiertas.append({'e': e['id'], 'n': p.ticket, 'compra': compra, 'entra': p.price_open, 'ahora': p.price_current, 'stop': p.sl, 'objetivo': p.tp or None, 't0': a_utc(p.time), 'eur': round(eur, 2), 'r': round(eur / rg, 3) if rg else None})
    return {'actualizado': int(time.time()), 'ops': sorted(ops, key=lambda o: o['t1']), 'abiertas': abiertas}

# ---------- Subirlo a GitHub, en segundo plano para no hacer esperar al bot ----------
_pend, _aviso, _hilo, _libre = None, threading.Event(), None, threading.Event(); _libre.set()
def publicar(datos, dias):
    global _pend, _hilo
    if not os.environ.get('GH_TOKEN') or not os.environ.get('GITHUB_REPOSITORY'): return
    _libre.clear(); _pend = (datos, dias); _aviso.set()
    if _hilo is None: _hilo = threading.Thread(target=_trabajar, daemon=True); _hilo.start()

def esperar(seg=60):
    """Antes de apagarse, deja que salga lo último."""
    _libre.wait(seg)

def _trabajar():
    global _pend
    while True:
        _aviso.wait(); _aviso.clear(); p = _pend
        for i in range(4):
            try: _subir(*p); break
            except Exception as x: print(f'La web de comparar no se ha actualizado (intento {i + 1} de 4): {x}', flush=True); time.sleep(4)
        if _pend is p and not _aviso.is_set(): _libre.set()

def _api(metodo, ruta, cuerpo=None):
    r = urllib.request.Request(f'https://api.github.com/repos/{os.environ["GITHUB_REPOSITORY"]}/{ruta}', method=metodo, data=json.dumps(cuerpo).encode() if cuerpo else None,
                               headers={'Authorization': f'Bearer {os.environ["GH_TOKEN"]}', 'Accept': 'application/vnd.github+json', 'Content-Type': 'application/json'})
    with urllib.request.urlopen(r, timeout=20) as h: return json.loads(h.read() or b'{}')

def _subir(datos, dias):
    try: v = _api('GET', f'contents/{FICHERO}?ref={RAMA}'); sha = v['sha']; antes = json.loads(base64.b64decode(v['content']))
    except urllib.error.HTTPError as x:
        if x.code != 404: raise
        sha, antes = None, {}
    # lo que pasó cada día (también los días sin operación) se va apuntando en el propio fichero
    todos = antes.get('dias', {})
    for k, v in dias.items(): todos[k] = {**todos.get(k, {}), **{a: b for a, b in v.items() if b}}
    texto = json.dumps({**datos, 'dias': todos}, ensure_ascii=False, separators=(',', ':'))
    if sha: _api('PUT', f'contents/{FICHERO}', {'message': 'Datos de MetaTrader', 'content': base64.b64encode(texto.encode()).decode(), 'branch': RAMA, 'sha': sha}); return
    arbol = _api('POST', 'git/trees', {'tree': [{'path': FICHERO, 'mode': '100644', 'type': 'blob', 'content': texto}]})
    com = _api('POST', 'git/commits', {'message': 'Datos de MetaTrader', 'tree': arbol['sha'], 'parents': []})
    _api('POST', 'git/refs', {'ref': f'refs/heads/{RAMA}', 'sha': com['sha']})

if __name__ == '__main__':
    import MetaTrader5 as mt5
    from mt5_orb import TODAS
    if not mt5.initialize(): sys.exit(f'No encuentro MetaTrader: {mt5.last_error()}')
    for e in TODAS: mt5.symbol_select(e['simbolo'], True)
    time.sleep(3); datos = {**juntar(mt5, TODAS), 'dias': {}}; mt5.shutdown()
    with open(sys.argv[1], 'w', encoding='utf8') as h: json.dump(datos, h, ensure_ascii=False)
    print(json.dumps(datos, ensure_ascii=False, indent=1))
