// Lista de activos no cripto para ampliar el alcance del bot (precios diarios de Yahoo Finance, gratis).
// Se usan fondos cotizados (ETF) en vez de futuros: su precio ya incluye los costes de mantenerlos
// (por ejemplo, el petróleo que se "estropea" al renovar contratos) y no tienen saltos artificiales.
export const GRUPOS = {
  'Bolsas': { SPY: 'S&P 500 (EE. UU.)', QQQ: 'Nasdaq 100', IWM: 'Pequeñas empresas EE. UU.', EWG: 'Alemania', EWJ: 'Japón', EWU: 'Reino Unido', EWP: 'España', EEM: 'Emergentes', FXI: 'China', EWZ: 'Brasil' },
  'Metales': { GLD: 'Oro', SLV: 'Plata', CPER: 'Cobre', PPLT: 'Platino', GDX: 'Mineras de oro' },
  'Energía': { USO: 'Petróleo', UNG: 'Gas natural', XLE: 'Petroleras' },
  'Agrícolas': { DBA: 'Agricultura (cesta)', CORN: 'Maíz', WEAT: 'Trigo', SOYB: 'Soja' },
  'Bonos': { TLT: 'Bonos EE. UU. 20 años', IEF: 'Bonos EE. UU. 7-10 años', TIP: 'Bonos ligados a inflación' },
  'Divisas': { UUP: 'Dólar', FXE: 'Euro', FXY: 'Yen', FXB: 'Libra', FXA: 'Dólar australiano', FXF: 'Franco suizo' },
  'Grandes empresas': { AAPL: 'Apple', MSFT: 'Microsoft', NVDA: 'Nvidia', AMZN: 'Amazon', GOOGL: 'Google', META: 'Meta', TSLA: 'Tesla', JPM: 'JPMorgan', XOM: 'Exxon', 'SAN.MC': 'Santander', 'ITX.MC': 'Inditex', 'IBE.MC': 'Iberdrola' },
};
