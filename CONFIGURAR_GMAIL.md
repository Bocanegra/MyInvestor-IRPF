# Gmail: métodos de importación

## Archivos EML, sin Google Cloud

1. Abre en Gmail una confirmación de operación de MyInvestor.
2. Pulsa el menú de tres puntos del propio mensaje.
3. Elige **Descargar mensaje**.
4. Arrastra uno o varios `.eml` a la pantalla **Importación de datos**.

Puedes crear un filtro en Gmail para localizar los mensajes:

- De: `notificaciones@myinvestor.es`
- Asunto contiene: `CONFIRMACIÓN DE OPERACIÓN DE VALORES`
- Etiqueta sugerida: `IRPF`

La aplicación no necesita acceder a Gmail para utilizar este método.

## Conexión directa mediante Gmail API

1. Crea o selecciona un proyecto en Google Cloud.
2. Activa Gmail API.
3. Configura la pantalla de consentimiento OAuth.
4. Crea un Client ID OAuth de tipo **Aplicación web**.
5. Añade `http://localhost:8765` como origen JavaScript autorizado.
6. Copia el Client ID terminado en `.apps.googleusercontent.com` en la aplicación y guarda la configuración.
7. Pulsa **Conectar con Gmail** y autoriza el acceso solicitado.

La aplicación busca confirmaciones de MyInvestor, muestra una vista previa y etiqueta los mensajes importados con una etiqueta independiente para la cartera activa, por ejemplo `IRPF/Mi cartera`.

## Texto copiado

También puedes copiar el contenido completo de la pantalla **Detalle de la orden** de MyInvestor y pegarlo en la opción de texto. Debe tratarse de una orden finalizada con sus datos de ejecución.
