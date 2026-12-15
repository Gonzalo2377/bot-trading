# Bot de trading: laboratorio

Fase 1 del proyecto: **probar estrategias con datos reales antes de arriesgar dinero.**
No usa cuentas, API keys ni dinero.

## Cómo usarlo

Necesita Node.js (ya instalado). Desde esta carpeta:

```powershell
node src/download.js   # descarga o actualiza los datos históricos (cripto, acciones, oro)
node src/run.js        # prueba todas las combinaciones y genera el informe
```

El informe queda en `resultados/informe.html` (se abre con el navegador).
Los números en bruto están en `resultados/resultados.json`.

## Simulador con dinero ficticio

```powershell
node src/simulador.js --repeticion   # repite 2025–2026 a toda velocidad: http://localhost:8788
node src/simulador.js                # en directo con precios reales de Binance: http://localhost:8787
```

El modo en directo guarda cada minuto el dinero, las operaciones y el historial en `data/directo.json`. Si se apaga el ordenador, al volver a arrancar sigue donde lo dejó y revisa las velas que pasaron mientras estaba apagado. Para empezar de cero con 1.000 €, se borra ese archivo.

Mientras el modo en directo está en marcha, Windows no se suspende por inactividad (`src/despierto.js`). La pantalla sí se apaga, y cerrar la tapa o elegir Suspender sigue suspendiendo.

La estrategia, los mercados, las reglas de seguridad y el riesgo del simulador se cambian en `config.js` (apartado `simulator`). Las ventas en corto están en `simulator.short` (con `enabled: false` el bot vuelve a solo comprar).

El panel es un "centro de control": enseña paso a paso cómo piensa el bot (datos, indicadores, señales, cerebro, riesgo, ejecución y posiciones), un radar con lo cerca que está cada mercado de comprar o vender, lo que el cerebro está probando y lo que ya ha aprendido. El botón **Solo cerrar** hace que no abra operaciones nuevas y deje terminar las abiertas.

### El cerebro

`src/cerebro.js` aprende de cada señal cerrada, gane o pierda: apunta en qué situación ocurrió (moneda, volumen, si Bitcoin subía, hora, miedo/codicia del mercado cripto, VIX de la bolsa) y cuánto se ganó. Ante una señal nueva, prevé el resultado mirando las parecidas y descarta las que prevé perdedoras.

- Solo aprende de operaciones ya cerradas, nunca del futuro.
- También sigue "en la sombra" las señales que descartó, para corregirse si se equivocó.
- Lo reciente pesa más que lo antiguo.
- Se examina a sí mismo: compara cómo salen las señales que aprueba y las que habría descartado. Con `useBrain: 'auto'` solo empieza a descartar cuando las aprobadas salen claramente mejor (0,15 R o más, con al menos 200 casos de cada tipo). Hoy todavía no lo consigue, así que solo observa.
- En directo guarda lo aprendido en `data/cerebro.json` cada 3 horas. Si se borra ese archivo, vuelve a estudiar el histórico al arrancar.

Otros estudios:

```powershell
node src/oro.js              # estudio del oro (resultados/oro.html)
node src/buscar.js --tf=1h   # busca estrategias rápidas en 12 criptomonedas (15m, 1h o 4h)
node src/costes.js           # cuánto cambian los resultados según las comisiones
node src/mejorar.js          # más mercados, filtros de seguridad y cerebro: qué mejora y qué no
node src/vender.js           # solo compras, solo ventas en corto o las dos cosas
node src/buscar_ventas.js    # busca estrategias de venta en corto (8 ideas, 136 variantes, comparadas con vender al azar)
node src/combinar_ventas.js  # cómo queda el dinero sumando las mejores ventas a las compras
node src/descargar_1m.js     # velas de 1 minuto de las 6 criptos más líquidas (6 meses)
node src/buscar_minutos.js   # estrategias de 1 y 5 minutos con 4 niveles de comisiones (incluido cero)
node src/pruebas_informe.js   # comisiones realistas, compras y ventas por separado, filtro diario de BTC, salidas que siguen al precio, límites de riesgo
node src/pruebas_lentas.js    # compras con velas de 4h y diarias con comisiones realistas
node src/backtest_actual.js      # backtest del bot tal y como está ahora (2023–hoy, años, meses, rachas)
node src/ultimos_dias.js      # qué habría hecho el bot en los últimos 60 días con las reglas de ahora (precios recién descargados)
node src/pruebas_metatrader.js  # ideas de los bots de MetaTrader (Turtle, stop a la entrada, rachas malas...) probadas en este bot
node src/retraso.js            # cuánto cuesta entrar 7, 15 o 30 minutos tarde tras cada señal (la nube revisa cada hora)
node src/pruebas_cortas.js       # efectos de velas cortas publicados (momento intradía, horas buenas) con costes
node src/descargar_activos.js   # precios diarios de bolsas, metales, energía, agrícolas, bonos, divisas y grandes empresas
node src/mas_activos.js         # la misma idea en esos mercados, con más criptos y mezclando con el bot cripto
node src/criptos_una_a_una.js   # cada cripto por separado; elige con 2023–24 y prueba a ciegas en 2025–hoy
node src/flujo.js               # ¿ayuda el volumen de compras/ventas agresivas (flujo comprador) de Binance?
node src/rotacion.js            # ¿rotar cada mes hacia las criptos o los grupos que mejor van?
node src/sesgo.js               # ¿cuánto es suerte? 12 criptos elegidas solo con datos de 2022 y 100 carteras al azar
node src/rotacion_2meses.js     # revisar la lista cada 2 meses: quitar las que pierden y meter las que ganan
node src/primera_vela.js        # ruptura de la primera vela (ORB) en Nueva York, Londres y Asia: cripto, oro, bolsa
node src/regla_btc.js           # ¿y si se quita la regla "10 % peor que Bitcoin" de los cortos? (incluye 2022)
node src/afinar_cortos.js       # afinar todos los ajustes de las ventas en corto y examinarlos a ciegas
node src/afinar_compras.js      # lo mismo con las compras, los huecos, el riesgo y el tamaño de vela
node src/afinar_examen.js       # examen de los mejores con criptos que no se usaron para afinar
node src/agresividad.js         # la barra de agresividad (niveles 1 a 10) y si conviene moverla según el mercado
node src/franja.js              # recalcula la franja de "¿va como debería?" (nube/franja.json)
node src/cada_hora.js          # ¿y si el bot mirara cada hora en vez de cada 4? (y cuánto depende el resultado de la hora del reloj)
node src/salidas.js            # ¿y si saliera de otra forma? stop a la entrada, stop que sigue al precio, límite de días
node src/otros_mercados.js      # ¿un bot que no sea de criptos? rebote en bolsa, tendencia en todo, momento mensual
node src/oro_datos.js           # baja todo el histórico de oro gratis (PAXG por horas, futuro del oro y GLD diarios)
node src/oro_bot.js             # bot de oro: ~35 ideas (tendencia, calendario, noche, rebotes, macro) con años de examen
node src/oro_diario.js          # bot de oro que opera cada día (velas de 1 h): rupturas, VWAP, volumen, velas, noche... frente al azar
node src/funding.js             # idea del artículo de X: el funding de los futuros en extremos (70 % para mirar, 30 % sin tocar, nota t > 3)
node src/memecoins.js           # la estrategia del vídeo de Grok: memecoins graduadas de pump.fun, 10 % por compra, stop 8 %, deja correr desde +15 %
node src/regimenes.js           # prompt «One-Person AI Hedge Fund»: 4 regímenes (calma, de lado, nervioso, caída libre) y su freno (--vecinos)
node src/grok_bot.js            # el bot del vídeo de Grok en local (6 agentes, 200 $ ficticios, memecoins de Solana): http://localhost:8790
node src/rueda_bot.js           # rueda de 10 agentes que vetan trampas (RugCheck, Jupiter, Solana; 200 $ ficticios): http://localhost:8791
node src/pump_bot.js            # bot Pump: monedas de pump.fun con 100 € ficticios, compra el rebote y pasa 8 pruebas antiestafa: http://localhost:8790 (sustituye al bot del vídeo)
node src/dos_bots.js            # Pump y la rueda a la vez, en la misma ventana (Ctrl+C para los dos)
```

## Qué hay en cada archivo

| Archivo | Qué hace |
|---|---|
| `config.js` | Mercados, fechas, comisiones, reglas de riesgo y ratios a probar. Lo que se toca para experimentar. |
| `src/download.js` | Descarga velas de Binance (cripto) y Yahoo Finance (acciones y oro). |
| `src/indicators.js` | Medias móviles, RSI, ATR, máximos. |
| `src/strategies.js` | Las estrategias. Para añadir una nueva, se copia una existente y se cambia la regla de entrada. |
| `src/backtest.js` | El motor: simula operación a operación con comisiones, deslizamiento, stop, objetivo y límites de riesgo. |
| `src/run.js` | Ejecuta todas las combinaciones, separa entrenamiento y prueba a ciegas, y llama al informe. |
| `src/report.js` | Genera el panel HTML. |

## Reglas del laboratorio

1. Se compra en la apertura de la vela **siguiente** a la señal, nunca a un precio que no se conocía todavía.
2. Si en una misma vela se tocan el stop y el objetivo, se cuenta como **pérdida**.
3. Las estrategias se eligen **solo** con el periodo de entrenamiento. El periodo "a ciegas" es el examen.
4. Toda estrategia se compara con **comprar y mantener** el mismo activo.

## Fases siguientes

2. Paper trading (dinero ficticio) en tiempo real con las estrategias que aprueben.
3. Dinero real pequeño, con tope máximo y reglas de apagado decididas antes de empezar.

## Liga de bots y avisos en el móvil

- **Liga** (`src/liga.js`): nueve versiones compiten en la nube desde la hora de `nube/liga.json`. Sus ajustes están escritos en ese archivo a propósito: no se tocan con la liga en marcha.
- **Avisos** (`src/avisos.js`): con la app gratuita ntfy. En la app, suscríbete a un nombre inventado y difícil de adivinar; en GitHub, guarda ese mismo nombre en Settings → Secrets and variables → Actions → New repository secret, con el nombre `AVISOS_TEMA`. Para apagarlos, borra el secreto.

## El bot en la nube (gratis, 24/7)

Panel en directo: https://gonzalo2377.github.io/bot-trading/

GitHub ejecuta el bot cada hora (`.github/workflows/bot.yml`) y publica el panel en GitHub Pages.
Cada pasada vuelve a simular desde el día de arranque (`nube/inicio.json`, se crea solo la primera vez)
con las velas reales de Binance, así que equivale a un bot encendido sin parar. Dinero ficticio, sin claves.

```
node src/simulador.js --nube   # una pasada en tu ordenador (crea docs/estado.json y docs/index.html)
node src/ver_nube.js           # ver esa página en http://localhost:8789
```

Para volver a empezar desde cero: borra `nube/inicio.json` en GitHub.
