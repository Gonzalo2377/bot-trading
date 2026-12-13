// Configuración del laboratorio. Todo lo que se puede ajustar está aquí.
//
// Cada mercado tiene:
//  - start: desde cuándo descargar datos
//  - split: antes de esta fecha = periodo de "entrenamiento" (donde elegimos estrategias);
//           después = prueba "a ciegas", que no se usa para elegir nada
//  - timeframes: temporalidad de las velas (15m = operaciones cortas, 1d = operaciones de semanas)

const crypto = { source: 'binance', timeframes: ['15m', '1h', '4h'], start: '2022-01-01', split: '2025-01-01' };
const stocks = { source: 'yahoo', timeframes: ['1d'], start: '2015-01-01', split: '2022-01-01' };

export const config = {
  markets: [
    // Cripto (abierto 24/7)
    { id: 'BTCUSDT', name: 'Bitcoin', type: 'cripto', ...crypto },
    { id: 'ETHUSDT', name: 'Ethereum', type: 'cripto', ...crypto },
    { id: 'SOLUSDT', name: 'Solana', type: 'cripto', ...crypto },
    // Bolsa (abierta ~6,5 h al día, de lunes a viernes)
    { id: 'SPY', name: 'S&P 500 (ETF)', type: 'acciones', ...stocks },
    { id: 'QQQ', name: 'Nasdaq 100 (ETF)', type: 'acciones', ...stocks },
    { id: 'NVDA', name: 'Nvidia', type: 'acciones', ...stocks },
    { id: 'GOOGL', name: 'Google', type: 'acciones', ...stocks },
    // Oro: el ETF GLD (bolsa, desde 2005) y PAXG (token respaldado por oro físico, cotiza 24/7 en Binance)
    { id: 'GLD', name: 'Oro (ETF)', type: 'oro', ...stocks, start: '2005-01-01', split: '2019-01-01' },
    { id: 'PAXGUSDT', name: 'Oro 24/7 (PAXG)', type: 'oro', source: 'binance', timeframes: ['1h', '4h'], start: '2021-01-01', split: '2024-01-01' },
  ],

  // Búsqueda de estrategias rápidas (varias operaciones al día) vigilando muchos mercados a la vez
  intraday: {
    symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'ADAUSDT', 'AVAXUSDT', 'LINKUSDT', 'LTCUSDT', 'DOTUSDT', 'PAXGUSDT'],
    timeframe: '15m',
    start: '2023-01-01',
    split: '2025-01-01',
    // Suponemos un sitio con comisiones bajas (por ejemplo, órdenes limitadas en un exchange barato)
    feePct: 0.0002, // 0,02 % por lado
    slippagePct: 0.0001, // 0,01 % por lado
  },

  // Qué estrategia usa el simulador (src/simulador.js). Sale de la búsqueda: node src/buscar.js --tf=1h
  // Medido con capital compartido entre los 12 mercados (riesgo 0,5 %):
  //   2023–2024: 1.000 € -> 1.406 €   ·   2025–hoy: 1.000 € -> 1.698 €   ·   peor caída ~25 %
  simulator: {
    timeframe: '1h',
    start: '2023-01-01',
    split: '2025-01-01',
    // Los 12 mercados con los que opera. Probado con 20 y 46 (node src/mejorar.js): con más altcoins pierde dinero.
    symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'ADAUSDT', 'AVAXUSDT', 'LINKUSDT', 'LTCUSDT', 'DOTUSDT', 'PAXGUSDT'],
    // Lista amplia para la investigación: criptomonedas grandes que ya cotizaban en Binance antes de 2023
    research: [
      'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'ADAUSDT', 'AVAXUSDT', 'LINKUSDT', 'LTCUSDT', 'DOTUSDT', 'PAXGUSDT',
      'TRXUSDT', 'ATOMUSDT', 'NEARUSDT', 'UNIUSDT', 'ETCUSDT', 'BCHUSDT', 'FILUSDT', 'APTUSDT', 'OPUSDT', 'ICPUSDT', 'XLMUSDT', 'HBARUSDT',
      'VETUSDT', 'ALGOUSDT', 'AAVEUSDT', 'SANDUSDT', 'MANAUSDT', 'AXSUSDT', 'EGLDUSDT', 'THETAUSDT', 'INJUSDT', 'GRTUSDT', 'CRVUSDT', 'LDOUSDT',
      'QNTUSDT', 'XTZUSDT', 'ZECUSDT', 'DASHUSDT', 'NEOUSDT', 'CHZUSDT', 'COMPUSDT', 'SNXUSDT', '1INCHUSDT', 'KAVAUSDT',
    ],
    // Compras: ruptura de máximos de 96 velas de 4h (16 días) en tendencia, 3:1. Con 1h ganaba solo con comisiones casi cero;
    // con comisiones realistas (0,09 % + 0,05 %) la de 4h sigue ganando en 2023–24 y en 2025–hoy (node src/pruebas_lentas.js).
    // Las velas de 1h se siguen usando para vigilar stops y objetivos.
    strategy: { family: 'ruptura', params: { n: 96, rr: 3 }, timeframe: '4h' },
    // Reglas de seguridad extra (se eligen con node src/mejorar.js)
    rules: {
      maxOpen: 4, // como mucho 4 compras abiertas a la vez (máx. 2 % del capital en riesgo). Con 6 caía más (node src/afinar_examen.js)
      maxOpenShort: 6, // y como mucho 6 ventas en corto
      btcFilter: false, // solo comprar si Bitcoin va subiendo (probado: empeora)
      volFilter: false, // solo si la ruptura viene con volumen (probado: mejora un periodo y empeora el otro)
      ctxFilter: false, // no comprar con miedo extremo o VIX alto (probado: mejora un periodo y empeora el otro)
      // El cerebro siempre aprende y opina. 'auto' = solo descarta señales cuando ha demostrado que acierta
      useBrain: 'auto',
    },
    // Ventas en corto (ganar cuando el precio cae). Sale de node src/buscar_ventas.js y node src/combinar_ventas.js:
    // vende la moneda que va un 10 % peor que Bitcoin en 7 días cuando Bitcoin es bajista y la moneda rompe su mínimo de 4 días.
    short: { enabled: true, timeframe: '4h', strategy: { family: 'debil_vs_btc', params: { gap: 10, rr: 2 } } },
    // No abre nada nuevo (ni compras ni cortos) en una moneda en caída libre: bajo su media de 200 velas de 4 h y más de un 15 % abajo en 7 días,
    // confirmado 3 velas seguidas. node src/regimenes.js --vecinos: mejora los 3 periodos con las dos listas sin caer más, pero es frágil (con 10 % o 20 % no siempre)
    sinCaidaLibre: true,
    // Comisiones realistas pagando a precio de mercado (por ejemplo Revolut X "taker" 0,09 %) + lo que se mueve el precio al ejecutar
    costs: { feePct: 0.0009, slippagePct: 0.0005 },
    riskPct: 0.005, // 0,5 % del capital por operación
    killSwitchPct: 0.30, // su peor caída histórica fue ~25 %: el interruptor salta si se supera claramente
  },

  // Operaciones muy rápidas (velas de 1 y 5 minutos): solo las criptos más líquidas. node src/buscar_minutos.js
  scalp: { symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'DOGEUSDT', 'BNBUSDT'] },

  initialCapital: 1000,

  // Costes, de forma conservadora
  feePct: 0.001, // 0,1 % por lado
  slippagePct: 0.0005, // 0,05 % por lado en órdenes a mercado (stop y entradas)

  // Reglas de riesgo
  riskPerTradePct: 0.01, // se arriesga como máximo el 1 % del capital por operación
  dailyLossLimitPct: 0.02, // si se pierde un 2 % en el día, no se abren más operaciones ese día
  killSwitchDrawdownPct: 0.10, // caída del 10 % desde el máximo = el bot se apagaría

  // Ratios beneficio/riesgo a probar (3 = ganar 3 veces lo que se arriesga)
  rewardRatios: [1, 1.5, 2, 3],
};
