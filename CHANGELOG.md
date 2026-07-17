# Historial de cambios

## 0.5.0 — 2026-07-13

- Añadido selector permanente de cartera en la cabecera.
- Creación de nuevas carteras identificadas únicamente mediante un nombre.
- Eliminación protegida escribiendo exactamente el nombre de la cartera.
- Impedido eliminar la única cartera existente.
- Separación completa de operaciones, FIFO, resultados fiscales, posiciones, papelera, auditoría, cotizaciones y backups.
- Importaciones y deduplicación limitadas a la cartera activa.
- La pantalla de importación muestra explícitamente la cartera de destino.
- Las vistas previas se invalidan al cambiar de cartera para evitar importaciones accidentales.
- Gmail utiliza etiquetas independientes por cartera (`IRPF/Nombre`).
- Exportaciones JSON y CSV identificadas con el nombre de la cartera.
- Migración automática de los datos y backups de versiones anteriores a una cartera inicial llamada **Mi cartera**.
- Nuevas API locales para listar, crear, seleccionar y eliminar carteras.
- Añadidas pruebas de migración, aislamiento de datos, backups y eliminación protegida.

## 0.4.1 — 2026-07-13

- Admite símbolos de TradingView con prefijo (`XETR:QUTM`) o sin él (`QUTM`).
- Normaliza alias de mercado frecuentes, incluido `XTR` a `XETR`.
- Ofrece en el modal una segunda sugerencia con el ticker simple cuando existe.
- Adapta la validación JSON y los enlaces externos a ambos formatos.

## 0.4.0 — 2026-07-13

- Añadido el botón **Cotización** en cada posición abierta.
- Nuevo modal informativo con último precio, variación y gráfico de TradingView.
- Configuración por ISIN mediante símbolos `BOLSA:SÍMBOLO` almacenados localmente.
- Sugerencias automáticas a partir del ticker y el mercado importados, con confirmación explícita del usuario.
- Posibilidad de recargar, abrir el instrumento en TradingView, cambiar el símbolo o eliminar la asociación.
- El componente externo se carga únicamente al consultar una cotización; la gestión fiscal continúa disponible offline.
- Las cotizaciones se mantienen completamente separadas del FIFO y de los importes fiscales.
- Añadida validación JSON para proveedor, ISIN, símbolo y fecha de actualización de cada correspondencia.
- Añadidas pruebas de normalización y sugerencia para mercados italiano, Xetra y NYSE.

## 0.3.2 — 2026-07-12

- Añadida deduplicación transversal entre EML, texto y Gmail mediante una huella exacta de ejecución.
- La huella combina operación, ISIN, fecha/hora de ejecución, títulos, divisa, bruto, comisión y neto.
- Las referencias distintas de una misma operación se conservan como alias en `sourceReferences`.
- La vista previa informa si la coincidencia se debe a la referencia o a los datos de ejecución.
- Las operaciones duplicadas exactas ya presentes en el JSON se consolidan automáticamente al iniciar, restaurar una copia o importar un JSON.
- La consolidación conserva el identificador original, prioriza los datos más completos del EML y registra la actuación en auditoría.
- Ampliada la validación JSON para comprobar el formato y la unicidad de los alias de referencia.
- Añadidas pruebas de regresión para el caso real con referencias `148639705/1` y `202605180045807`.

## 0.3.1 — 2026-07-12

- Corregida la importación de órdenes limitadas cuyo detalle usa la etiqueta **Precio límite** en lugar de **Precio**.
- El parser acepta ahora `Precio`, `Precio límite` y `Precio medio` dentro de los datos de ejecución.
- Añadida una prueba de regresión con una compra de `ISHARES PHYSICAL GOLD ETC`.
- Se mantiene la clasificación de los productos `ETC` como `OTRO_ETP`.

## 0.3.0 — 2026-07-12

- Versión visible en la barra lateral, pie y título de la ventana.
- Renombrada la sección a **Importación de datos**.
- Tres métodos de importación excluyentes: `.eml`, texto copiado y Gmail con Google Cloud.
- Nuevo parser de texto del detalle de órdenes de MyInvestor.
- Cálculo del precio unitario efectivo cuando el precio mostrado está redondeado.
- Gmail Identity Services se carga solo al conectar con Gmail.
- Importación idempotente por referencia: crea o actualiza en una única escritura.
- Vista previa común para los tres métodos.
- Enlace fiscal directo al portal oficial de IRPF de la AEAT.
- Validación profunda del JSON y recuperación automática desde copias válidas.
- Clasificación prioritaria de productos apalancados/inversos como `OTRO_ETP`.
