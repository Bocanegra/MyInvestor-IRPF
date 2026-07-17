# Componentes y servicios de terceros

## decimal.js 10.6.0

Copyright © 2025 Michael Mclaughlin.
Licencia MIT. Se incluye localmente en `app/vendor/decimal.js`.

Proyecto: https://github.com/MikeMcl/decimal.js

## Chart.js 4.5.0

Copyright © 2014-2025 Chart.js Contributors.
Licencia MIT. Se incluye localmente en `app/vendor/chart.umd.min.js`.

Proyecto: https://www.chartjs.org/

## TradingView Widgets

La consulta opcional de cotizaciones carga bajo demanda el widget **Symbol Overview** desde los servidores de TradingView. No se distribuye una copia local del widget ni se almacena su información de mercado en los cálculos fiscales.

Documentación: https://www.tradingview.com/widget-docs/widgets/charts/symbol-overview/

Durante el uso normal, `decimal.js` y `Chart.js` se cargan desde la carpeta local. Solo la función de cotizaciones realiza una conexión externa y únicamente cuando el usuario abre el modal correspondiente.
