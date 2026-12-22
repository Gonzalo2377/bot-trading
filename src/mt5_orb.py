# PRIMERA VELA DE NUEVA YORK en MetaTrader 5 (SOLO CUENTA DEMO).
# Cada día de bolsa, cuando cierra la vela de 5 minutos de las 9:30 de Nueva York (15:30 en España):
#   - pone una orden de compra justo encima de su máximo y otra de venta justo debajo de su mínimo
#   - la primera que salta es la operación del día; la otra se cancela
#   - stop en el otro extremo de la vela; objetivo: ganar R veces lo arriesgado (oro ×1, TQQQ ×10)
#   - si no ha saltado ni el stop ni el objetivo, cierra a las 15:55 de Nueva York (21:55 en España), justo antes del cierre de la bolsa
# Arriesga el 1 % de la cuenta en cada operación. Se niega a operar si la cuenta no es DEMO.
# Tres maneras de usarlo (variable MT5_MODO):
#   local  (por defecto) con MetaTrader 5 abierto en este PC y «Trading algorítmico» en verde; no se apaga nunca.
#          .venv_mt5\Scripts\python src\mt5_orb.py   ·   estado en http://localhost:8797/estado
#   nube   en GitHub (.github/workflows/mt5.yml): entra con MT5_LOGIN, MT5_PASSWORD y MT5_SERVER (secretos que pone
#          el dueño de la cuenta), pone las órdenes y vigila. GitHub corta a las 6 horas: si al acabar su turno
#          sigue abierta, la deja con su stop y su objetivo puestos en MetaTrader y pasa el relevo al turno de cierre.
#   cierre el turno de la tarde en GitHub: sigue la operación que haya y la cierra a las 21:55 si sigue abierta.
#   prueba solo se conecta y cuenta lo que ve: no opera.
import atexit, json, os, queue, re, sys, time, threading, urllib.request, datetime as dt
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from zoneinfo import ZoneInfo
import MetaTrader5 as mt5
for _f in (sys.stdout, sys.stderr):
    try: _f.reconfigure(encoding='utf-8')
    except Exception: pass

RAIZ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIR = os.path.join(RAIZ, 'data', 'mt5'); FILE = os.path.join(DIR, 'estado.json')
PUERTO = int(os.environ.get('PORT', 8797))
NY = ZoneInfo('America/New_York')
ESTRATEGIAS = [
    {'id': 'oro', 'simbolo': 'XAUUSD', 'R': 1, 'magia': 930101, 'nombre': 'Oro primera vela ×1'},
    {'id': 'tqqq', 'simbolo': 'TQQQ', 'R': 10, 'magia': 930102, 'nombre': 'TQQQ primera vela ×10'},
]
RIESGO = 0.01      # 1 % de la cuenta por operación
MARGEN_MAX = 0.45  # cada estrategia usa como mucho el 45 % del dinero como garantía
TARDE_MIN = 10     # si arranca más de 10 min después de la vela, ese día no opera (ya habría pasado la rotura)
CIERRE_MIN = 6 * 60 + 25  # cierra 6 h 25 min después de la apertura: 15:55 de Nueva York, 21:55 en España (la bolsa cierra a las 16:00)
MODO = os.environ.get('MT5_MODO', 'local')
ARRANQUE = time.time()
LIMITE = None     # en la nube: hora del servidor a la que acaba el turno (GitHub corta a las 6 h)

def hora(): return time.strftime('%H:%M:%S')
def decir(txt, movil=None):
    """Lo apunta en el registro. Al móvil solo va si se le da movil=(título, texto): entrar, cerrar y problemas, nada más."""
    print(f'{hora()} {txt}', flush=True)
    E['mensajes'].insert(0, {'t': time.time(), 'texto': txt}); del E['mensajes'][200:]
    if movil and MODO in ('nube', 'cierre'): avisar(*movil)

def problema(txt):
    """Algo va mal: al registro y al móvil. El bucle puede repetir el mismo fallo cada 10 s: al móvil va una sola vez."""
    decir(txt, ('⚠️ MetaTrader', txt))

_cola, _hilo, _dichos = queue.Queue(), None, set()
def avisar(titulo, texto):
    """Aviso al móvil con ntfy (el mismo canal que el bot de los 1000 €: secreto AVISOS_TEMA).
    Se manda en segundo plano: si ntfy va lento, el bot no se queda parado con órdenes a medias."""
    global _hilo
    tema = (os.environ.get('AVISOS_TEMA') or '').strip()
    if not re.fullmatch(r'[A-Za-z0-9_-]{6,64}', tema) or (titulo, texto) in _dichos: return
    _dichos.add((titulo, texto)); _cola.put({'topic': tema, 'title': titulo, 'message': texto, 'priority': 4})
    if _hilo is None: _hilo = threading.Thread(target=_mandar, daemon=True); _hilo.start()

def _mandar():
    while True:
        m = _cola.get()
        for i in range(3):
            try:
                urllib.request.urlopen(urllib.request.Request('https://ntfy.sh', data=json.dumps(m).encode('utf8'), headers={'Content-Type': 'application/json'}), timeout=15).read(); break
            except Exception as x: print(f'{hora()} El aviso al móvil no ha salido (intento {i + 1} de 3): {x}', flush=True); time.sleep(5)
        _cola.task_done()

@atexit.register
def _esperar_avisos():
    """Antes de apagarse, deja salir los avisos que queden (como mucho 40 s)."""
    fin = time.monotonic() + 40
    while _cola.unfinished_tasks and time.monotonic() < fin: time.sleep(0.2)

def num(x, d=2): return f'{abs(x):,.{d}f}'.translate(str.maketrans(',.', '.,'))
def euros(x): return ('−' if x < 0 else '+') + num(x) + ' €'
def corto(e): return e['nombre'].split()[0]

def sin_romper(f):
    """Redactar un aviso nunca puede estropear una operación: si falla, se queda sin aviso y el bot sigue."""
    def g(*a, **k):
        try: return f(*a, **k)
        except Exception as x: print(f'{hora()} No he podido redactar el aviso: {x}', flush=True); return None
    return g

@sin_romper
def aviso_entrada(e, p):
    """(título, texto) de una operación que acaba de entrar."""
    compra = p.type == mt5.POSITION_TYPE_BUY; dg = mt5.symbol_info(e['simbolo']).digits
    gana, pierde = (mt5.order_calc_profit(mt5.ORDER_TYPE_BUY if compra else mt5.ORDER_TYPE_SELL, e['simbolo'], p.volume, p.price_open, x) if x else None for x in (p.tp, p.sl))
    return (f'🟢 Compra: {corto(e)}' if compra else f'🔻 Venta en corto: {corto(e)}',
            '\n'.join(x for x in (f'{"" if compra else "Apuesta a que baja. "}A {num(p.price_open, dg)}', f'🎯 Si sale bien: {euros(gana)}' if gana else '', f'🛡️ Si sale mal: {euros(pierde)}' if pierde else '') if x) + '\nMetaTrader (demo)')

@sin_romper
def aviso_cierre(e, r, t0, por_hora=False):
    """(título, texto) de la operación del día ya cerrada."""
    ds = [d for d in (mt5.history_deals_get(dt.datetime.fromtimestamp(t0 - 3600, dt.UTC), dt.datetime.fromtimestamp(t0 + 8 * 3600, dt.UTC)) or []) if d.magic == e['magia'] and d.entry != mt5.DEAL_ENTRY_IN]
    motivo = {mt5.DEAL_REASON_SL: 'Saltó el stop', mt5.DEAL_REASON_TP: 'Llegó al objetivo'}.get(ds[-1].reason if ds else None, 'Cerrada por la hora' if por_hora else 'Operación cerrada')
    a = mt5.account_info()
    return f'{"🎉" if r >= 0 else "❌"} {euros(r)} con {corto(e)}', f'{motivo}\n💰 Cuenta demo: {num(a.balance)} €'

def leer():
    for f in (FILE, FILE + '.copia'):
        try:
            with open(f, encoding='utf8') as h: return json.load(h)
        except Exception: pass
    return {'dias': {}, 'mensajes': []}
E = leer()
def guardar():
    os.makedirs(DIR, exist_ok=True)
    texto = json.dumps(E, ensure_ascii=False)
    for f in (FILE, FILE + '.copia'):
        for i in range(8):
            try:
                with open(f + '.tmp', 'w', encoding='utf8') as h: h.write(texto)
                os.replace(f + '.tmp', f); break
            except OSError: time.sleep(0.2 * (i + 1))

# ---------- Conexión y seguros ----------
conectado = False
def conectar():
    global conectado
    if conectado and mt5.terminal_info() is not None: return True
    if os.environ.get('MT5_LOGIN'):  # en la nube: entra con los secretos de GitHub (nunca se escriben en ningún sitio)
        conectado = mt5.initialize(path=os.environ.get('MT5_RUTA') or None, login=int(os.environ['MT5_LOGIN']), password=os.environ.get('MT5_PASSWORD', ''),
                                   server=os.environ.get('MT5_SERVER', 'MetaQuotes-Demo'), timeout=120000)
    else: conectado = mt5.initialize()
    if not conectado: return False
    for e in ESTRATEGIAS: mt5.symbol_select(e['simbolo'], True)
    return True

def puede_operar():
    """Solo cuenta DEMO, con el trading algorítmico encendido. Si no, no toca nada."""
    a, t = mt5.account_info(), mt5.terminal_info()
    if a is None or t is None: return 'MetaTrader no tiene ninguna cuenta abierta'
    if a.trade_mode != mt5.ACCOUNT_TRADE_MODE_DEMO: return f'la cuenta abierta NO es demo ({a.server}): no opero con dinero de verdad'
    if not t.trade_allowed: return 'el botón «Trading algorítmico» está apagado: púlsalo para que se ponga verde'
    if not a.trade_allowed or not a.trade_expert: return 'la cuenta no deja operar a programas'
    return None

_desfase = None
def desfase():
    """Horas que el reloj del servidor va por delante de UTC (MetaTrader da las horas del servidor).
    Solo se fía de un precio recién llegado; si no hay ninguno (mercado parado), usa el último cálculo bueno."""
    global _desfase
    for e in ESTRATEGIAS:
        t = mt5.symbol_info_tick(e['simbolo'])
        if t and t.time:
            d = (t.time - time.time()) / 3600
            if abs(d - round(d)) * 3600 < 90: _desfase = round(d); E['desfase'] = _desfase; break
    if _desfase is None: return E.get('desfase') if E.get('desfase') is not None else desfase_fijo()
    return _desfase

def desfase_fijo():
    """Sin precios recientes: el servidor de MetaQuotes va 7 horas por delante de Nueva York (también con el cambio de hora)."""
    return round(dt.datetime.now(NY).utcoffset().total_seconds() / 3600) + 7

def esperar_precios(seg=180):
    """Recién abierto MetaTrader, los precios tardan un poco en llegar: espera a tenerlos."""
    for i in range(seg // 5):
        if all((t := mt5.symbol_info_tick(e['simbolo'])) and t.bid > 0 for e in ESTRATEGIAS): return True
        time.sleep(5)
    return False

def apertura_hoy():
    """Hora de la apertura de Nueva York (9:30) de hoy, en el reloj del servidor de MetaTrader."""
    hoy = dt.datetime.now(NY).date()
    if hoy.weekday() >= 5: return hoy, None
    a = dt.datetime(hoy.year, hoy.month, hoy.day, 9, 30, tzinfo=NY).timestamp()
    d = desfase()
    return hoy, (None if d is None else int(a + d * 3600))

def vela(simbolo, t0):
    r = mt5.copy_rates_range(simbolo, mt5.TIMEFRAME_M5, dt.datetime.fromtimestamp(t0, dt.UTC), dt.datetime.fromtimestamp(t0 + 1, dt.UTC))
    r = [x for x in (r if r is not None else []) if int(x['time']) == t0]
    return r[0] if r else None

def relleno(s):
    return mt5.ORDER_FILLING_FOK if s.filling_mode & 1 else mt5.ORDER_FILLING_IOC if s.filling_mode & 2 else mt5.ORDER_FILLING_RETURN

def volumen(e, entrada, stop):
    """Lotes para perder el 1 % de la cuenta si salta el stop, sin pasar del 45 % de la cuenta en garantía."""
    s, a = mt5.symbol_info(e['simbolo']), mt5.account_info()
    p1 = mt5.order_calc_profit(mt5.ORDER_TYPE_BUY, e['simbolo'], 1.0, entrada, stop)
    if not p1: return 0, 'no sé cuánto se pierde por lote'
    v = a.equity * RIESGO / abs(p1)
    m1 = mt5.order_calc_margin(mt5.ORDER_TYPE_BUY, e['simbolo'], 1.0, entrada)
    nota = ''
    if m1 and v * m1 > a.equity * MARGEN_MAX: v = a.equity * MARGEN_MAX / m1; nota = ' (limitado por la garantía: arriesga menos del 1 %)'
    v = int(v / s.volume_step) * s.volume_step
    v = min(round(v, 6), s.volume_max)
    if v < s.volume_min: return 0, 'el stop es tan grande que ni el lote mínimo cabe en el 1 %'
    return v, nota

ultimo_codigo = 0
def enviar(req):
    global ultimo_codigo
    r = mt5.order_send(req); ultimo_codigo = r.retcode if r else 0
    ok = r is not None and r.retcode in (mt5.TRADE_RETCODE_DONE, mt5.TRADE_RETCODE_PLACED)
    return ok, (r.order if r else 0), (f'{r.retcode} {r.comment}' if r else str(mt5.last_error()))

def mias(e):
    pos = [p for p in (mt5.positions_get(symbol=e['simbolo']) or []) if p.magic == e['magia']]
    ords = [o for o in (mt5.orders_get(symbol=e['simbolo']) or []) if o.magic == e['magia']]
    return pos, ords

def entrar_ya(e, compra, stop):
    """Entra al precio del momento, con el stop en el otro extremo de la vela. El precio real de entrada puede no ser el que
    se ve (en la demo TQQQ se ve con 15 min de retraso): al entrar, ajusta el objetivo y la cantidad a ese precio."""
    s = mt5.symbol_info(e['simbolo']); tk = mt5.symbol_info_tick(e['simbolo']); dg = s.digits
    signo = 1 if compra else -1; precio = tk.ask if compra else tk.bid
    if (precio - stop) * signo <= 0: return None, 'el precio ya está al otro lado del stop'
    vol, nota = volumen(e, precio, stop)
    if not vol: return None, nota
    ok, _, err = enviar({'action': mt5.TRADE_ACTION_DEAL, 'symbol': e['simbolo'], 'volume': vol, 'type': mt5.ORDER_TYPE_BUY if compra else mt5.ORDER_TYPE_SELL, 'price': round(precio, dg),
                         'sl': round(stop, dg), 'tp': round(precio + e['R'] * abs(precio - stop) * signo, dg), 'deviation': 100, 'magic': e['magia'], 'comment': f'ORB {e["id"]} x{e["R"]}',
                         'type_time': mt5.ORDER_TIME_GTC, 'type_filling': relleno(s)})
    if not ok: return None, err
    for _ in range(20):
        pos, _o = mias(e)
        if pos: break
        time.sleep(0.5)
    else: return f'{"compra" if compra else "venta"} ya, sin confirmar aún el precio (stop {stop:.{dg}f}, {vol:g} lotes{nota})', ''
    p = pos[0]; entrada = p.price_open; obj = entrada + e['R'] * abs(entrada - stop) * signo
    if round(obj, dg) != round(p.tp, dg):
        ok, _, err = enviar({'action': mt5.TRADE_ACTION_SLTP, 'symbol': e['simbolo'], 'position': p.ticket, 'sl': round(stop, dg), 'tp': round(obj, dg), 'magic': e['magia']})
        if not ok: problema(f'[{e["nombre"]}] No he podido ajustar el objetivo: {err}'); obj = p.tp
    tope, _n = volumen(e, entrada, stop); sobra = round(int((p.volume - tope) / s.volume_step + 1e-6) * s.volume_step, 6); queda = p.volume
    if tope and sobra >= s.volume_min:  # ha entrado más lejos del stop de lo que se veía: quita lo que pasa del 1 %
        tk = mt5.symbol_info_tick(e['simbolo'])
        ok, _, err = enviar({'action': mt5.TRADE_ACTION_DEAL, 'symbol': e['simbolo'], 'position': p.ticket, 'volume': sobra, 'type': mt5.ORDER_TYPE_SELL if compra else mt5.ORDER_TYPE_BUY,
                             'price': tk.bid if compra else tk.ask, 'deviation': 100, 'magic': e['magia'], 'comment': 'ORB ajuste', 'type_filling': relleno(s)})
        if ok: queda = round(p.volume - sobra, 6)
        else: problema(f'[{e["nombre"]}] No he podido ajustar la cantidad: {err}')
    return f'{"compra" if compra else "venta"} ya a {entrada:.{dg}f} (stop {stop:.{dg}f}, objetivo {obj:.{dg}f}, {queda:g} lotes{nota})', ''

def orden_rotura(e, req):
    """Pone una orden de rotura. Devuelve 'puesta', 'ya' (MetaTrader dice que el precio ya ha pasado por ahí) o 'no', y el error."""
    compra = req['type'] == mt5.ORDER_TYPE_BUY_STOP
    for i in range(6):
        ok, _, err = enviar(req)
        if ok: return 'puesta', ''
        if ultimo_codigo != mt5.TRADE_RETCODE_INVALID_PRICE: return 'no', err
        s, tk = mt5.symbol_info(e['simbolo']), mt5.symbol_info_tick(e['simbolo'])
        falta = req['price'] - tk.ask if compra else tk.bid - req['price']  # lo que se ve que falta para la rotura
        if falta <= 0 or falta > 2 * s.trade_stops_level * s.point: return 'ya', err  # ha roto (o rompió ya y aquí se ve con retraso)
        time.sleep(1)  # está pegado al precio de la orden y MetaTrader no la deja tan cerca: prueba otra vez
    return 'ya', err

def cerrar_todo(e, motivo):
    s = mt5.symbol_info(e['simbolo']); pos, ords = mias(e)
    for o in ords: enviar({'action': mt5.TRADE_ACTION_REMOVE, 'order': o.ticket})
    for p in pos:
        t = mt5.symbol_info_tick(e['simbolo']); compra = p.type == mt5.POSITION_TYPE_BUY
        ok, _, err = enviar({'action': mt5.TRADE_ACTION_DEAL, 'symbol': e['simbolo'], 'position': p.ticket, 'volume': p.volume, 'type': mt5.ORDER_TYPE_SELL if compra else mt5.ORDER_TYPE_BUY,
                             'price': t.bid if compra else t.ask, 'deviation': 100, 'magic': e['magia'], 'comment': 'ORB cierre', 'type_filling': relleno(s)})
        if ok: decir(f'[{e["nombre"]}] Cierro la operación ({motivo}): {p.profit:+.2f} €.')
        else: problema(f'[{e["nombre"]}] No he podido cerrar la operación: {err}')

def limpiar_viejas(t0):
    """Lo que siga abierto de otro día (si un turno de cierre no llegó a arrancar) se cierra antes de empezar."""
    for e in ESTRATEGIAS:
        pos, ords = mias(e)
        for o in ords:
            if o.time_setup < t0 - 3600: enviar({'action': mt5.TRADE_ACTION_REMOVE, 'order': o.ticket}); decir(f'[{e["nombre"]}] Quito una orden que quedó de otro día.')
        viejas = [p for p in pos if p.time < t0 - 3600]
        if viejas:
            s = mt5.symbol_info(e['simbolo'])
            for p in viejas:
                t = mt5.symbol_info_tick(e['simbolo']); compra = p.type == mt5.POSITION_TYPE_BUY
                ok, _, err = enviar({'action': mt5.TRADE_ACTION_DEAL, 'symbol': e['simbolo'], 'position': p.ticket, 'volume': p.volume, 'type': mt5.ORDER_TYPE_SELL if compra else mt5.ORDER_TYPE_BUY,
                                     'price': t.bid if compra else t.ask, 'deviation': 100, 'magic': e['magia'], 'comment': 'ORB cierre viejo', 'type_filling': relleno(s)})
                if ok: decir(f'[{e["nombre"]}] Cierro una operación que quedó abierta de otro día: {p.profit:+.2f} €.', (f'{"🎉" if p.profit >= 0 else "❌"} {euros(p.profit)} con {corto(e)}', 'Quedó abierta de otro día y la cierro ahora'))
                else: problema(f'[{e["nombre"]}] No he podido cerrar la operación de otro día: {err}')

def resultado_dia(e, t0):
    ds = mt5.history_deals_get(dt.datetime.fromtimestamp(t0 - 3600, dt.UTC), dt.datetime.fromtimestamp(t0 + 8 * 3600, dt.UTC)) or []
    return sum(d.profit + d.commission + d.swap + d.fee for d in ds if d.magic == e['magia'] and d.symbol == e['simbolo'])

# ---------- Lo que hace cada estrategia en cada vuelta ----------
def reloj(e, ahora_srv):
    """La hora de los precios de este mercado. En la demo, las acciones de EE. UU. llegan con 15 min de retraso:
    todo (la vela, las órdenes, los cierres) va con esos precios, así que el bot sigue su reloj y no el de la pared."""
    tk = mt5.symbol_info_tick(e['simbolo'])
    if tk and tk.time and tk.time > ahora_srv - 3 * 3600: return min(ahora_srv, int(tk.time))
    return ahora_srv  # sin precios recientes (festivo, fin de semana): el de la pared

def paso(e, hoy, t0, ahora_srv):
    pared, ahora_srv = ahora_srv, reloj(e, ahora_srv)
    clave = str(hoy); D = E['dias'].setdefault(clave, {}); S = D.setdefault(e['id'], {'fase': 'esperando'})
    fin = t0 + CIERRE_MIN * 60  # 15:55 de Nueva York
    s = mt5.symbol_info(e['simbolo'])
    if S['fase'] == 'esperando':
        if ahora_srv < t0 + 300: return
        # ¿Ya había órdenes o una operación de hoy (porque se reinició el bot)? Entonces sigue con ellas, no pone otras
        pos, ords = mias(e)
        hubo = any(d.magic == e['magia'] for d in (mt5.history_deals_get(dt.datetime.fromtimestamp(t0, dt.UTC), dt.datetime.fromtimestamp(t0 + 8 * 3600, dt.UTC)) or []))
        if pos or ords:  # si ya saltó una (hay operación o ya hubo una), la orden que quede sobra: se cancelará en la siguiente vuelta
            S['fase'] = 'puesta' if ords else 'dentro'; S['pendientes'] = len(ords) + (1 if pos or hubo else 0)
            decir(f'[{e["nombre"]}] Ya había {"una operación abierta" if pos else "órdenes puestas"} de hoy: sigo con ellas.'); return
        if hubo: S['fase'] = 'hecho'; S['resultado'] = resultado_dia(e, t0); decir(f'[{e["nombre"]}] La operación de hoy ya está hecha y cerrada.'); return
        if MODO == 'cierre': S['fase'] = 'sin operación'; return  # el turno de cierre nunca pone órdenes nuevas
        v = vela(e['simbolo'], t0)
        if v is None:  # puede venir con retraso: se espera hasta 40 min
            if pared > t0 + 300 + 40 * 60: S['fase'] = 'sin vela'; decir(f'[{e["nombre"]}] No hay vela de las 9:30 (¿festivo en EE. UU.?): hoy no opero.')
            return
        if ahora_srv > t0 + 300 + TARDE_MIN * 60: S['fase'] = 'tarde'; problema(f'[{e["nombre"]}] He llegado tarde a la vela de las 9:30 de hoy: hoy no opero.'); return
        hi, lo = float(v['high']), float(v['low']); rango = hi - lo
        if rango <= 0: S['fase'] = 'sin rango'; return
        tk = mt5.symbol_info_tick(e['simbolo']); dg = s.digits
        S.update(hi=hi, lo=lo)
        puestas, quedan, dentro = [], 0, False
        if tk.ask >= hi or tk.bid <= lo:  # ya ha roto
            txt, err = entrar_ya(e, tk.ask >= hi, lo if tk.ask >= hi else hi)
            if txt: puestas.append(txt); dentro = True
            else: problema(f'[{e["nombre"]}] No he podido entrar: {err}')
        else:
            for compra, precio, stop in ((True, hi, lo), (False, lo, hi)):
                nom = 'compra si sube' if compra else 'venta si baja'; obj = precio + e['R'] * rango * (1 if compra else -1)
                vol, nota = volumen(e, precio, stop)
                if not vol: decir(f'[{e["nombre"]}] No pongo «{nom}»: {nota}.'); continue
                como, err = orden_rotura(e, {'action': mt5.TRADE_ACTION_PENDING, 'symbol': e['simbolo'], 'volume': vol, 'type': mt5.ORDER_TYPE_BUY_STOP if compra else mt5.ORDER_TYPE_SELL_STOP,
                    'price': round(precio, dg), 'sl': round(stop, dg), 'tp': round(obj, dg), 'deviation': 100, 'magic': e['magia'], 'comment': f'ORB {e["id"]} x{e["R"]}',
                    'type_time': mt5.ORDER_TIME_GTC, 'type_filling': mt5.ORDER_FILLING_RETURN})
                if como == 'puesta': quedan += 1; puestas.append(f'{nom} a {precio:.{dg}f} (stop {stop:.{dg}f}, objetivo {obj:.{dg}f}, {vol:g} lotes{nota})'); continue
                if como == 'no': problema(f'[{e["nombre"]}] MetaTrader no acepta la orden «{nom}»: {err}'); continue
                # el precio ya ha pasado por ahí: es la rotura de hoy. Quita la otra orden y entra al precio del momento
                pos, ords = mias(e)
                if pos: dentro = True; break  # la otra ha saltado mientras tanto: esa es la operación de hoy
                txt, err2 = entrar_ya(e, compra, stop)
                if not txt: problema(f'[{e["nombre"]}] El precio ya ha pasado por {precio:.{dg}f} y no he podido entrar: {err2}'); continue
                for o in mias(e)[1]: enviar({'action': mt5.TRADE_ACTION_REMOVE, 'order': o.ticket})
                decir(f'[{e["nombre"]}] El precio ya había pasado por {precio:.{dg}f}: entro al precio del momento.')
                puestas = [txt]; quedan = 0; dentro = True; break
        if puestas or dentro:
            S['pendientes'] = quedan; S['fase'] = 'dentro' if dentro else 'puesta'
            for o in (mias(e)[1] if dentro else []): enviar({'action': mt5.TRADE_ACTION_REMOVE, 'order': o.ticket})
            decir(f'[{e["nombre"]}] Vela de las 9:30: máximo {hi:.{dg}f}, mínimo {lo:.{dg}f}. ' + ('Dentro: ' if dentro else 'Pongo: ') + ('; '.join(puestas) or 'ha saltado una orden') + '.', aviso_entrada(e, pos[0]) if dentro and (pos := mias(e)[0]) else None)
        else: S['fase'] = 'error'
        return
    if S['fase'] in ('puesta', 'dentro'):
        pos, ords = mias(e)
        if S['fase'] == 'puesta' and (pos or len(ords) < S.get('pendientes', 2)):  # una ha saltado: la otra sobra (solo una operación al día)
            for o in ords: enviar({'action': mt5.TRADE_ACTION_REMOVE, 'order': o.ticket})
            S['fase'] = 'dentro'
            if pos: p = pos[0]; decir(f'[{e["nombre"]}] Ha roto por {"arriba: compro" if p.type == mt5.POSITION_TYPE_BUY else "abajo: vendo"} a {p.price_open}. Cancelo la otra orden.', aviso_entrada(e, p))
            else: decir(f'[{e["nombre"]}] Una orden ha saltado y ya se ha cerrado. Cancelo la otra.')
        if pared >= fin: cerrar_todo(e, 'es la hora de cerrar: 15:55 en Nueva York, 21:55 en España'); S['fase'] = 'cerrando'; return  # reloj de la pared: con el de los precios retrasados, la bolsa ya estaría cerrada
        if S['fase'] == 'dentro' and not pos:
            ds = [d for d in (mt5.history_deals_get(dt.datetime.fromtimestamp(t0, dt.UTC), dt.datetime.fromtimestamp(t0 + 8 * 3600, dt.UTC)) or []) if d.magic == e['magia']]
            if not any(d.entry != mt5.DEAL_ENTRY_IN for d in ds):  # aún no consta la salida: puede ser que MetaTrader tarde en contarlo
                S.setdefault('sin_pos', pared)
                if pared - S['sin_pos'] < 60: return
                if not ds: S['fase'] = 'sin operación'; decir(f'[{e["nombre"]}] No queda ninguna orden ni operación, y hoy no se ha operado.'); return
            r = resultado_dia(e, t0); S['fase'] = 'hecho'; S['resultado'] = r
            decir(f'[{e["nombre"]}] Operación cerrada (stop u objetivo): {"gana" if r >= 0 else "pierde"} {abs(r):.2f} €.', aviso_cierre(e, r, t0))
        return
    if S['fase'] == 'cerrando':
        pos, ords = mias(e)
        if pos or ords: cerrar_todo(e, 'sigue abierta a la hora de cerrar'); return
        r = resultado_dia(e, t0); S['fase'] = 'hecho'; S['resultado'] = r
        decir(f'[{e["nombre"]}] Día terminado: {r:+.2f} €.', aviso_cierre(e, r, t0, por_hora=True)) if r else decir(f'[{e["nombre"]}] Día terminado sin operación: el precio no rompió la vela.')

# ---------- Bucle ----------
aviso = None
def bucle():
    global aviso
    decir('Empiezo. Opero en MetaTrader solo si la cuenta es DEMO.')
    while True:
        espera = 10
        try:
            if not conectar(): m = 'No encuentro MetaTrader 5: ábrelo e inicia sesión en la cuenta demo.'
            else: m = puede_operar()
            if m != aviso:
                if m: decir('En pausa: ' + m)
                elif aviso: decir('Todo en orden otra vez: sigo.')
                aviso = m
            if not m:
                hoy, t0 = apertura_hoy()
                if t0:
                    ahora_srv = int(time.time() + desfase() * 3600)
                    for e in ESTRATEGIAS:
                        try: paso(e, hoy, t0, ahora_srv)
                        except Exception as x: problema(f'[{e["nombre"]}] Error: {x}')
                    if t0 + 290 <= ahora_srv <= t0 + 1800: espera = 2  # justo al cerrar la vela (o la que llega con retraso), mira cada 2 s
                    E['apertura'] = t0 - desfase() * 3600
                a = mt5.account_info(); E['cuenta'] = {'servidor': a.server, 'demo': a.trade_mode == mt5.ACCOUNT_TRADE_MODE_DEMO, 'saldo': a.balance, 'valor': a.equity, 'moneda': a.currency}
            E['aviso'] = m; E['latido'] = time.time()
            guardar()
        except Exception as x:
            decir(f'Error en la vuelta: {x}'); espera = 30
        time.sleep(espera)

FINALES = ('hecho', 'tarde', 'sin vela', 'sin rango', 'sin volumen', 'error', 'sin operación')
def resumen_github(lineas):
    f = os.environ.get('GITHUB_STEP_SUMMARY')
    if f:
        with open(f, 'a', encoding='utf8') as h: h.write('\n'.join(lineas) + '\n')

def prueba():
    """Solo mira: se conecta, comprueba el seguro y cuenta qué haría hoy. No pone ninguna orden."""
    ok = conectar(); print('Conecta con MetaTrader:', ok, mt5.last_error(), flush=True)
    if not ok: sys.exit(1)
    precios = esperar_precios()
    a, t = mt5.account_info(), mt5.terminal_info()
    lineas = [f'Precios recibidos: {precios} · hora del servidor: UTC{desfase():+d} (la regla fija dice UTC{desfase_fijo():+d})',
              f'Servidor: {a.server} · demo: {a.trade_mode == mt5.ACCOUNT_TRADE_MODE_DEMO} · saldo: {a.balance:.2f} {a.currency}',
              f'Trading algorítmico encendido: {t.trade_allowed} · la cuenta deja operar a programas: {a.trade_allowed and a.trade_expert}',
              f'Seguro: {puede_operar() or "todo en orden, podría operar"}']
    hoy, t0 = apertura_hoy()
    lineas.append(f'Hoy ({hoy}): ' + ('no hay bolsa' if not t0 else f'la vela de las 9:30 de Nueva York es a las {dt.datetime.fromtimestamp(t0, dt.UTC):%H:%M} del servidor'))
    for e in ESTRATEGIAS:
        s = mt5.symbol_info(e['simbolo']); tk = mt5.symbol_info_tick(e['simbolo'])
        lineas.append(f'{e["simbolo"]}: {"se puede operar" if s and s.trade_mode == mt5.SYMBOL_TRADE_MODE_FULL else "NO se puede operar"} · precio {tk.bid if tk else "?"}')
    for l in lineas: print(l, flush=True)
    resumen_github(['### Prueba de conexión (no opera)'] + ['- ' + l for l in lineas])
    if os.environ.get('AVISOS_TEMA'): avisar('🔔 Prueba de MetaTrader', 'Funciona. Solo te avisaré cuando entre, cuando cierre o si algo falla.'); print('Aviso de prueba: enviando al móvil', flush=True)
    else: print('Sin avisos al móvil: falta el secreto AVISOS_TEMA', flush=True)
    mt5.shutdown()

def nube():
    """Turno de la vela: GitHub lo arranca hacia las 15:00 (hora de España). Pone las órdenes y vigila hasta que acaba su tiempo."""
    global LIMITE
    decir('Empiezo en la nube. Opero solo si la cuenta es DEMO.')
    for i in range(6):
        if conectar(): break
        decir(f'No consigo entrar en MetaTrader ({mt5.last_error()}). Reintento en 20 s.'); time.sleep(20)
    else: problema('No he podido entrar en MetaTrader. Si hay algo abierto, sigue con su stop y su objetivo puestos.'); sys.exit(1)
    if not esperar_precios(): decir('Los precios aún no llegan: calculo la hora del servidor con la regla fija.')
    m = puede_operar()
    if m: problema('No opero: ' + m); resumen_github(['No opera: ' + m]); sys.exit(1)
    hoy, t0 = apertura_hoy()
    if not t0: decir('Hoy no hay bolsa en Nueva York.'); return
    ahora_srv = int(time.time() + desfase() * 3600)
    if ahora_srv < t0 - 75 * 60: decir('Aún falta más de una hora para la vela: este arranque no es el de hoy (el otro horario es por el cambio de hora).'); return
    if ahora_srv > t0 + 300 + TARDE_MIN * 60: problema('GitHub me ha arrancado tarde: la vela de hoy ya pasó y no opero.'); resumen_github(['Arrancó tarde: hoy no opera.']); return
    limpiar_viejas(t0)
    LIMITE = int(ARRANQUE + desfase() * 3600 + 340 * 60)  # el trabajo de GitHub empieza unos minutos antes y muere a los 358 min
    vigilar(hoy, t0)
    if any(E['dias'].get(str(hoy), {}).get(e['id'], {}).get('fase') not in FINALES for e in ESTRATEGIAS):
        decir('Se acaba mi turno en GitHub (6 horas como mucho). Lo abierto se queda en MetaTrader con su stop y su objetivo, y llamo al turno de cierre de las 21:55.')
        salida_github('relevo', 'si'); salida_github('hora', int(time.time() + desfase() * 3600))
    resumen(hoy, '### Primera vela de Nueva York (demo) · turno de la vela')

def cerradas_en_el_cambio(t0):
    """Entre un turno y otro pasan unos minutos sin bot: si justo entonces saltó un stop o un objetivo, avisa ahora."""
    desde = os.environ.get('MT5_RELEVO', '')
    if not desde.isdigit(): return
    ds = mt5.history_deals_get(dt.datetime.fromtimestamp(t0, dt.UTC), dt.datetime.fromtimestamp(t0 + 8 * 3600, dt.UTC)) or []
    for e in ESTRATEGIAS:
        if not mias(e)[0] and any(d.magic == e['magia'] and d.entry != mt5.DEAL_ENTRY_IN and d.time >= int(desde) for d in ds):
            r = resultado_dia(e, t0); decir(f'[{e["nombre"]}] Se cerró entre un turno y otro: {r:+.2f} €.', aviso_cierre(e, r, t0))

def turno_cierre():
    """El turno de la tarde: lo llama el de la vela al acabar su tiempo. Sigue lo que quede y lo cierra a las 21:55."""
    decir('Turno de cierre en la nube.')
    for i in range(6):
        if conectar(): break
        decir(f'No consigo entrar en MetaTrader ({mt5.last_error()}). Reintento en 20 s.'); time.sleep(20)
    else: problema('No he podido entrar en MetaTrader. Si hay algo abierto, sigue con su stop y su objetivo puestos.'); sys.exit(1)
    if not esperar_precios(): decir('Los precios aún no llegan: calculo la hora del servidor con la regla fija.')
    m = puede_operar()
    if m: problema('No opero: ' + m); resumen_github(['No opera: ' + m]); sys.exit(1)
    hoy, t0 = apertura_hoy()
    if not t0: return
    limpiar_viejas(t0)
    cerradas_en_el_cambio(t0)
    if not any(sum(map(len, mias(e))) for e in ESTRATEGIAS): decir('No queda nada abierto de hoy: no hay nada que cerrar.'); resumen(hoy, '### Turno de cierre: no quedaba nada abierto'); return
    vigilar(hoy, t0, hasta=t0 + CIERRE_MIN * 60 + 20 * 60)
    resumen(hoy, '### Primera vela de Nueva York (demo) · turno de cierre')

def vigilar(hoy, t0, hasta=None):
    while True:
        ahora_srv = int(time.time() + desfase() * 3600)
        for e in ESTRATEGIAS:
            try: paso(e, hoy, t0, ahora_srv)
            except Exception as x: problema(f'[{e["nombre"]}] Error: {x}')
        if all(E['dias'].get(str(hoy), {}).get(e['id'], {}).get('fase') in FINALES for e in ESTRATEGIAS): break
        if LIMITE and ahora_srv > LIMITE: break
        if hasta and ahora_srv > hasta: problema('Son más de las 22:10 y no he podido cerrar todo: míralo en MetaTrader.'); break
        time.sleep(2 if t0 + 290 <= ahora_srv <= t0 + 1800 else 10)

def salida_github(clave, valor):
    f = os.environ.get('GITHUB_OUTPUT')
    if f:
        with open(f, 'a', encoding='utf8') as h: h.write(f'{clave}={valor}\n')

def resumen(hoy, titulo):
    D = E['dias'].get(str(hoy), {})
    lineas = [titulo] + [f'- {e["nombre"]}: {D.get(e["id"], {}).get("fase")} · resultado {D.get(e["id"], {}).get("resultado", 0):+.2f} €' for e in ESTRATEGIAS]
    lineas += ['', '#### Lo que ha pasado'] + ['- ' + x['texto'] for x in reversed(E['mensajes'])]
    resumen_github(lineas)
    mt5.shutdown()

class Web(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path.startswith('/estado'):
            cuerpo = json.dumps({**E, 'estrategias': ESTRATEGIAS}, ensure_ascii=False).encode('utf8')
            self.send_response(200); self.send_header('Content-Type', 'application/json; charset=utf-8'); self.send_header('Cache-Control', 'no-store'); self.end_headers(); self.wfile.write(cuerpo)
        else: self.send_response(404); self.end_headers()
    def log_message(self, *a): pass

if __name__ == '__main__':
    if MODO == 'prueba': prueba(); sys.exit(0)
    if MODO == 'nube': nube(); sys.exit(0)
    if MODO == 'cierre': turno_cierre(); sys.exit(0)
    try: srv = ThreadingHTTPServer(('127.0.0.1', PUERTO), Web)
    except OSError: print(f'La primera vela de Nueva York ya está encendida en otra ventana (http://localhost:{PUERTO}/estado).', flush=True); sys.exit(1)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    print(f'Primera vela de Nueva York en MetaTrader (solo demo): http://localhost:{PUERTO}/estado', flush=True)
    bucle()
