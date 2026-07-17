# MyInvestor-IRPF

Aplicación local para registrar compras y ventas de acciones, ETF y otros productos a partir de datos de MyInvestor. La interfaz es HTML, CSS y JavaScript; el lanzador Python local guarda los JSON y genera copias de seguridad independientes para cada cartera.

## Inicio

1. Descomprime la carpeta completa.
2. Haz doble clic en `iniciar.command` en macOS, o ejecuta `python3 servidor_local.py` desde la carpeta.
3. Abre `http://localhost:8765` si no se abre automáticamente.

Los datos permanecen en el ordenador y el servidor solo escucha en `127.0.0.1`.

## Carteras independientes

La cabecera permite seleccionar, crear y eliminar carteras. Cada cartera se identifica únicamente mediante un nombre.

Cada cartera mantiene de forma totalmente independiente:

- operaciones y papelera;
- posiciones abiertas;
- asignaciones FIFO y resultados fiscales;
- alertas de recompra;
- historial de auditoría;
- asociaciones de cotizaciones;
- importaciones y comprobación de duplicados;
- copias de seguridad.

No existe ningún cálculo fiscal compartido entre carteras. La pantalla de importación muestra siempre el nombre de la cartera de destino.

Para crear una cartera, pulsa **+ Nueva** e introduce un nombre no repetido. Para eliminarla, pulsa **Eliminar** y escribe exactamente su nombre. No se puede eliminar la única cartera existente.

## Migración desde versiones anteriores

Cuando la aplicación detecta por primera vez el formato antiguo de una sola cartera:

1. crea automáticamente una cartera llamada **Mi cartera**;
2. copia en ella `data/operaciones-irpf.json`;
3. copia sus backups anteriores a la carpeta de esa cartera;
4. conserva los ficheros originales para que la migración sea reversible.

## Importación de datos

La pantalla **Importación de datos** ofrece tres vías excluyentes para cada lote:

- archivos `.eml` descargados desde Gmail;
- texto copiado desde el detalle de una orden finalizada de MyInvestor;
- conexión directa con Gmail mediante un Client ID OAuth de Google Cloud.

Una vista previa queda asociada a la cartera activa. Si se cambia de cartera antes de confirmar, debe prepararse de nuevo. Gmail utiliza una etiqueta diferente para cada cartera, con el formato `IRPF/Nombre de la cartera`.

## Detección de operaciones repetidas

La aplicación identifica una operación ya almacenada dentro de la cartera activa de dos formas:

1. Coincidencia de cualquiera de sus referencias de origen.
2. Coincidencia exacta de la huella de ejecución: tipo de operación, ISIN, fecha y hora de ejecución, número de títulos, divisa, importe bruto, comisión e importe neto.

La segunda regla permite reconocer como una sola operación un `.eml` y un texto de MyInvestor aunque utilicen referencias distintas. Las referencias se conservan en `sourceReferences`.

## Cotizaciones informativas

En **Resumen → Posiciones abiertas**, cada posición permite configurar o consultar un símbolo de TradingView. Los símbolos pueden guardarse con prefijo de bolsa (`XETR:QUTM`) o como ticker simple (`QUTM`).

La asociación se almacena dentro de la cartera actual, vinculada al ISIN. Las cotizaciones requieren Internet, pueden contener datos diferidos y nunca modifican los cálculos FIFO ni los importes fiscales.

## Datos y copias

Catálogo de carteras:

```text
 data/portfolios.json
```

Datos independientes:

```text
 data/portfolios/<id-interno>/operaciones-irpf.json
 backups/portfolios/<id-interno>/
```

La exportación JSON y los CSV corresponden únicamente a la cartera activa. La restauración de backups tampoco afecta a las demás carteras.

## Gmail

La importación de `.eml` no requiere credenciales ni modifica mensajes. La conexión directa requiere configurar Google Cloud según `CONFIGURAR_GMAIL.md`.

## Limitaciones fiscales

Los cálculos FIFO, resultados y alertas de recompra son orientativos. Deben contrastarse con la documentación oficial de la AEAT o con un asesor antes de presentar la declaración.
