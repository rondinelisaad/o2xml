# Manual de SciXML 0.4.18

[Português (Brasil)](manual-scixml-pt-br.md) · Español · [English](manual-scixml-en.md)

La interfaz de SciXML está disponible en portugués de Brasil, español e inglés. Para usar los nombres de los controles de este manual, selecciona **Español** en el selector **Idioma** de la barra superior.

## Elegir el paquete para Windows

Los paquetes de esta tabla son para Windows 10 u 11 en equipos x64. Si tienes dudas sobre la arquitectura, consulta **Tipo de sistema** en **Configuración → Sistema → Acerca de**.

| ¿Cómo quieres usar SciXML? | Archivo |
| --- | --- |
| Instalar con el asistente | [SciXML_0.4.18_x64-setup.exe][setup] |
| Instalar con Windows Installer, según las indicaciones de tu equipo de TI | [SciXML_0.4.18_x64_en-US.msi][msi] |
| Ejecutar desde una carpeta, sin instalar SciXML | [SciXML-0.4.18-windows-x64-portable.zip][portable] |

Los archivos están en la sección **Assets** de la [versión SciXML 0.4.18][release].

## Instalar en Windows

1. Descarga el archivo `-setup.exe`. Si tu equipo de TI te indica que uses Windows Installer, descarga el `.msi`. Basta con ejecutar uno de los dos instaladores.
2. Abre el archivo en la carpeta de descargas y sigue el asistente hasta completar la instalación.
3. Busca **SciXML** en el menú **Inicio** y abre la aplicación.

Para abrir archivos XML directamente desde el Explorador de archivos, selecciona los documentos, haz clic derecho y elige **Abrir con → SciXML**. Los documentos se abren en pestañas de la misma ventana, incluso si SciXML ya está abierto.

Si Windows muestra un aviso de SmartScreen o bloquea la ejecución en un equipo administrado, comprueba que el archivo proceda de la [versión oficial][release] y consulta a tu equipo de TI. [Soporte de Microsoft sobre protección de aplicaciones][smartscreen]

## Usar la edición portátil en Windows

1. Descarga el [ZIP portátil][portable].
2. En el Explorador de archivos, haz clic con el botón derecho en el ZIP, elige **Extraer todo…** y selecciona una carpeta en la que puedas guardar archivos. [Instrucciones de Microsoft para extraer un ZIP][unzip]
3. Abre la carpeta extraída que contiene `SciXML.exe`. Mantén `xml-libxml2-helper.exe`, `scixml-packtools-validator.exe` y la carpeta `resources` junto al ejecutable. La validación y la vista previa utilizan estos componentes.
4. Haz doble clic en `SciXML.exe` desde la carpeta extraída. Si Microsoft Edge WebView2 Runtime ya está instalado, puedes usar esta edición sin instalar SciXML en Windows ni tener permisos de administrador. Si falta el entorno de ejecución, usa el instalador oficial o solicita a TI que lo instale. [Microsoft Edge WebView2 Runtime][webview]

Para actualizar la edición portátil, cierra SciXML, extrae el nuevo ZIP en otra carpeta y ejecuta `SciXML.exe` desde allí. Guarda los XML y sus archivos asociados en una carpeta de trabajo propia para poder abrirlos desde cualquier versión.

### Verificar el ZIP descargado

Descarga también el [archivo SHA-256][checksum]. Abre PowerShell en la carpeta que contiene el ZIP y ejecuta el siguiente comando. [Referencia de Get-FileHash][filehash]

```powershell
(Get-FileHash -Algorithm SHA256 -LiteralPath '.\SciXML-0.4.18-windows-x64-portable.zip').Hash
```

Compara el resultado con el código que aparece al inicio del archivo `.sha256`. Las mayúsculas y minúsculas son equivalentes. Si los códigos son distintos, vuelve a descargar el ZIP de la [versión oficial][release] antes de ejecutarlo.

## Abrir y editar un XML

- Usa **Abrir…** para seleccionar uno o varios XML, o arrastra los archivos del Explorador a la ventana. Usa **Nuevo** para crear un XML en blanco.
- Usa **Indentar XML** para volver a aplicar el formato a todo el documento. Usa **Guardar** o `Ctrl+S` en Windows para guardar los cambios.
- Coloca el puntero sobre el editor, mantén pulsada la tecla `Ctrl` y gira la rueda del ratón para aumentar o reducir el tamaño del texto. Haz doble clic en el nombre de la etiqueta de apertura o de cierre para seleccionar el elemento completo, con ambas etiquetas y el contenido.
- Al cambiar el nombre de una etiqueta de apertura que tiene su par, el editor también actualiza la etiqueta de cierre. Con una DTD o un esquema reconocido, pulsa `Ctrl+Espacio` dentro de la etiqueta para ver sugerencias de atributos o dentro de las comillas para ver los valores definidos por el esquema.
- Haz clic en la **×** de la pestaña para cerrar un archivo. Si hay cambios, elige **Guardar**, **No guardar** o **Cancelar**. Al cerrar la aplicación con cambios pendientes, el cuadro de diálogo ofrece **Guardar y cerrar**, **Cerrar sin guardar** o **Cancelar**.

Al cambiar el idioma, las pestañas y los cambios pendientes se conservan. SciXML vuelve a validar el XML activo en el idioma seleccionado y valida los demás al seleccionar sus pestañas.

## Validar XML, JATS y SPS

1. Abre el artículo y haz clic en **Validar**. Si hay un problema de sintaxis XML, haz clic en la fila correspondiente de **Problemas**, corrige la sintaxis y vuelve a validar.
2. Consulta las etapas en **Marco de validación**. SciXML reconoce el `DOCTYPE` de JATS Publishing y, dentro del elemento `<article>`, el atributo `specific-use` que indica el perfil SPS.

   | Perfil del artículo | DTD de referencia | Atributos del elemento `<article>` |
   | --- | --- | --- |
   | SPS 1.9 | JATS Publishing 1.1 | `dtd-version="1.1" specific-use="sps-1.9"` |
   | SPS 1.10 | JATS Publishing 1.3 | `dtd-version="1.3" specific-use="sps-1.10"` |

3. Revisa **Problemas**. Los diagnósticos se agrupan en **Críticos**, **Errores**, **Advertencias** e **Información**, en ese orden, cuando hay resultados. La etiqueta indica el origen, como **JATS 1.1**, **JATS 1.3** o **SPS 1.10**. Haz clic en un mensaje para ir a la línea y la columna indicadas. Para abrir el primer diagnóstico de una etapa con problemas, pulsa esa etapa en **Marco de validación**.
4. Después de las correcciones, guarda el XML y haz clic en **Validar** otra vez. Si una etapa figura como **no disponible**, consulta su mensaje en **Problemas** antes de dar el artículo por validado.

La buena formación del XML, la conformidad con la DTD JATS y las reglas de publicación SPS se comprueban de forma independiente. Con un XML bien formado, la etapa SPS puede ejecutarse aunque la DTD JATS detecte errores. La aplicación puede reconocer los perfiles de la tabla sin abrir un proyecto. La validación de SPS 1.10 usa Packtools 4.19.5, incluido también en la edición portátil, y no requiere instalar Python. La etapa SPS 1.10 puede aprobarse con advertencias, que siguen visibles en **Problemas**.

## Comparar dos XML en SciXML

1. Abre el primer XML, deja activa su pestaña y haz clic en **Comparar…**. Selecciona el segundo XML para el panel derecho.
2. Desplázate por cualquiera de los paneles. El otro se desplaza a la posición correspondiente. Haz clic en una diferencia de la lista para ir al fragmento resaltado en ambos paneles.
3. Edita el texto directamente en cualquiera de los dos lados. Para copiar una diferencia de derecha a izquierda, usa **Aplicar** junto a esa diferencia.
4. Pulsa **Guardar** en el panel del documento que quieras guardar. Esta acción guarda solo ese XML. Si quieres guardar los dos, usa **Guardar** en cada panel.

## Mover una pestaña entre ventanas y monitores

1. Con ambos documentos abiertos, arrastra una pestaña fuera de la ventana principal. También puedes hacer clic con el botón derecho en su nombre y elegir **Abrir en una ventana nueva**.
2. Mueve la ventana separada al otro monitor o colócala al lado de la principal. Al iniciar SciXML, la ventana principal intenta ajustarse al área de trabajo del monitor donde está el puntero.
3. Para reunir las pestañas, arrastra la pestaña de la ventana separada a la barra de pestañas principal o usa **Volver a la ventana principal** en el menú de la pestaña. Se mantienen los cambios pendientes y la posición del cursor. Si era la última pestaña de la ventana separada, esa ventana se cierra.

## Consultar la vista previa de SciELO

Con un artículo JATS abierto, haz clic en **Modo Autor → Vista previa SciELO**. Para cargar figuras locales, conserva los archivos de imagen junto al XML en las rutas relativas que indica el artículo. La vista previa puede mostrar archivos locales `.tif` y `.tiff` convirtiéndolos a PNG para su visualización. Consulta en la barra de vista previa cuántas imágenes se cargaron y cuántas se omitieron. Para volver al código, haz clic en **Código XML**.

[release]: https://github.com/rondinelisaad/o2xml/releases/tag/scixml-v0.4.18
[setup]: https://github.com/rondinelisaad/o2xml/releases/download/scixml-v0.4.18/SciXML_0.4.18_x64-setup.exe
[msi]: https://github.com/rondinelisaad/o2xml/releases/download/scixml-v0.4.18/SciXML_0.4.18_x64_en-US.msi
[portable]: https://github.com/rondinelisaad/o2xml/releases/download/scixml-v0.4.18/SciXML-0.4.18-windows-x64-portable.zip
[checksum]: https://github.com/rondinelisaad/o2xml/releases/download/scixml-v0.4.18/SciXML-0.4.18-windows-x64-portable.zip.sha256
[unzip]: https://support.microsoft.com/es-es/windows/experience/storage-filemanagement/zip-and-unzip-files
[webview]: https://developer.microsoft.com/microsoft-edge/webview2/#download-section
[smartscreen]: https://support.microsoft.com/es-es/windows/security/threat-malware-protection/protect-your-pc-from-unwanted-software
[filehash]: https://learn.microsoft.com/es-es/powershell/module/microsoft.powershell.utility/get-filehash
