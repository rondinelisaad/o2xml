# SciXML 0.4.18 user guide

[Português (Brasil)](manual-scixml-pt-br.md) · [Español](manual-scixml-es.md) · English

## Choose a Windows package

These packages are for Windows 10 or 11 on x64 PCs. If you are unsure which architecture your computer uses, check **System type** under **Settings → System → About**.

| How do you want to use SciXML? | File |
| --- | --- |
| Install with the setup wizard | [SciXML_0.4.18_x64-setup.exe][setup] |
| Install with Windows Installer as directed by your IT team | [SciXML_0.4.18_x64_en-US.msi][msi] |
| Run from a folder without installing SciXML | [SciXML-0.4.18-windows-x64-portable.zip][portable] |

The files are under **Assets** on the [SciXML 0.4.18 release page][release].

## Install on Windows

1. Download the `-setup.exe` file. If your IT team directs you to use Windows Installer, download the `.msi`. You only need one installer.
2. Open the file from your downloads folder and follow the wizard to finish installing.
3. Find **SciXML** in the **Start** menu and open it. To switch to the English interface, select **English** in the language selector on the top toolbar.

To open XML files directly from File Explorer, select the files, right-click and choose **Open with → SciXML**. The documents open in tabs in the same window, including when SciXML is already running.

If Windows displays a SmartScreen warning or blocks the app on a managed computer, check that you downloaded the file from the [official release page][release] and contact your IT team. [Microsoft Support on app protection][smartscreen]

## Use the portable edition on Windows

1. Download the [portable ZIP][portable].
2. In File Explorer, right-click the ZIP, choose **Extract All…**, and select a folder you can write to. [Microsoft instructions for extracting a ZIP][unzip]
3. Open the extracted folder that contains `SciXML.exe`. Keep `xml-libxml2-helper.exe`, `scixml-packtools-validator.exe`, and the `resources` folder beside it. Validation and the preview rely on these files.
4. Double-click `SciXML.exe` in the extracted folder. With the Microsoft Edge WebView2 Runtime already present, you can run this edition without installing SciXML or using administrator privileges. If the runtime is missing, use the official Microsoft installer or ask your IT team to install it. [Microsoft Edge WebView2 Runtime][webview]

To update the portable edition, close SciXML, extract the new ZIP to a separate folder, and run `SciXML.exe` from there. Keep your XML and related files in a separate working folder so you can open them from any version.

### Verify the downloaded ZIP

Download the [SHA-256 file][checksum] as well. Open PowerShell in the folder containing the ZIP and run the command below. [Get-FileHash reference][filehash]

```powershell
(Get-FileHash -Algorithm SHA256 -LiteralPath '.\SciXML-0.4.18-windows-x64-portable.zip').Hash
```

Compare the result with the code at the start of the `.sha256` file. Uppercase and lowercase letters are equivalent. If the codes differ, download the ZIP from the [official release page][release] again before you run it.

## Open and edit XML

- Choose **Open…** to select one or more XML files, or drag the files from File Explorer into the window. Choose **New** to create a blank XML document.
- Use **Indent XML** to reformat the entire document. Click **Save** or press `Ctrl+S` on Windows to save your changes.
- Hold `Ctrl` while scrolling the mouse wheel over the editor to change the font size. Double-click the name of an opening or closing tag to select the entire element, including both tags and the content.
- When you rename an opening tag that has a matching closing tag, the editor updates the closing tag too. With a recognized DTD or schema, press `Ctrl+Space` inside the tag for attribute suggestions or inside the quotes for values defined by the schema.
- Click the tab's **×** to close one file. If it has unsaved changes, choose **Save**, **Don't save**, or **Cancel**. When you close the application with unsaved files, the dialog offers **Save and close**, **Close without saving**, or **Cancel**.

Changing the language keeps tabs and unsaved edits open. SciXML validates the active XML again in the selected language and validates other XML files when you select their tabs.

## Validate XML, JATS, and SPS

1. Open the article and click **Validate**. If there is an XML syntax problem, click its row in **Problems**, correct the syntax, and validate again.
2. Check the stages in the **Validation Framework** panel. SciXML recognizes the JATS Publishing `DOCTYPE` and reads the SPS profile from the `specific-use` attribute on `<article>`.

   | Article profile | Reference DTD | Attributes on `<article>` |
   | --- | --- | --- |
   | SPS 1.9 | JATS Publishing 1.1 | `dtd-version="1.1" specific-use="sps-1.9"` |
   | SPS 1.10 | JATS Publishing 1.3 | `dtd-version="1.3" specific-use="sps-1.10"` |

3. Review the **Problems** panel. It groups diagnostics under **Critical**, **Errors**, **Warnings**, and **Information**, in that order, when there are results for those groups. Each diagnostic has a source label such as **JATS 1.1**, **JATS 1.3**, or **SPS 1.10**. Click a message to go to its line and column. To jump to the first diagnostic of a stage with problems, click that stage in **Validation Framework**.
4. After making corrections, save the XML and click **Validate** again. If a stage is **unavailable**, review its message in **Problems** before treating the article as validated.

XML well-formedness, JATS DTD conformance, and SPS publishing rules are checked independently. If the XML is well-formed, the SPS stage can run even when the JATS DTD reports errors. SciXML can recognize the profiles above without an open project. SPS 1.10 validation uses Packtools 4.19.5, bundled with both Windows editions, without requiring a separate Python installation. The SPS 1.10 stage can pass with warnings, which stay visible in **Problems**.

## Compare two XML files in SciXML

1. Open the first XML file, keep its tab active, and click **Compare…**. Select the second XML file for the right pane.
2. Scroll either pane. The other pane follows the corresponding position. Click a difference in the list to jump to the highlighted text in both panes.
3. Edit text directly in either pane. To copy a difference from right to left, click **Apply** next to it.
4. Click **Save** in the pane for the document you want to save. This saves only that XML file. To save both documents, click **Save** in each pane.

## Move a tab between windows and monitors

1. With both documents open, drag a tab out of the main window. You can also right-click the tab name and choose **Open in new window**.
2. Move the detached window to the other monitor or place it next to the main window. At startup, SciXML tries to fit the main window within the work area of the monitor that contains the pointer.
3. To bring the tabs together, drag the tab from the detached window back onto the main tab bar or choose **Return to main window** from the tab menu. The tab retains its unsaved changes and cursor position. If you move its last tab, the detached window closes.

## View the SciELO preview

With a JATS article open, click **Author Mode → SciELO preview**. To display local figures, keep the image files with the XML at the relative paths referenced in the article. The preview can display local `.tif` and `.tiff` files by converting them to PNG. Check the preview toolbar for the number of loaded and skipped images. To return to the code, click **XML Source**.

[release]: https://github.com/rondinelisaad/o2xml/releases/tag/scixml-v0.4.18
[setup]: https://github.com/rondinelisaad/o2xml/releases/download/scixml-v0.4.18/SciXML_0.4.18_x64-setup.exe
[msi]: https://github.com/rondinelisaad/o2xml/releases/download/scixml-v0.4.18/SciXML_0.4.18_x64_en-US.msi
[portable]: https://github.com/rondinelisaad/o2xml/releases/download/scixml-v0.4.18/SciXML-0.4.18-windows-x64-portable.zip
[checksum]: https://github.com/rondinelisaad/o2xml/releases/download/scixml-v0.4.18/SciXML-0.4.18-windows-x64-portable.zip.sha256
[unzip]: https://support.microsoft.com/en-us/windows/experience/storage-filemanagement/zip-and-unzip-files
[webview]: https://developer.microsoft.com/microsoft-edge/webview2/#download-section
[smartscreen]: https://support.microsoft.com/en-us/windows/security/threat-malware-protection/protect-your-pc-from-unwanted-software
[filehash]: https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.utility/get-filehash
