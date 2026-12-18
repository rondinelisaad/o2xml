# Manual do SciXML 0.4.18

Português (Brasil) · [Español](manual-scixml-es.md) · [English](manual-scixml-en.md)

## Escolher o pacote para Windows

Os pacotes abaixo são para Windows 10 ou 11 em computadores x64. Se tiver dúvida sobre a arquitetura do computador, confira **Tipo de sistema** em **Configurações → Sistema → Sobre**.

| Como quer usar o SciXML? | Arquivo |
| --- | --- |
| Instalar com o assistente | [SciXML_0.4.18_x64-setup.exe][setup] |
| Instalar pelo Windows Installer, conforme orientação da sua TI | [SciXML_0.4.18_x64_en-US.msi][msi] |
| Executar de uma pasta, sem instalar o SciXML | [SciXML-0.4.18-windows-x64-portable.zip][portable] |

Os arquivos ficam na seção **Assets** da [release SciXML 0.4.18][release].

## Instalar no Windows

1. Baixe o arquivo `-setup.exe`. Se sua equipe de TI orientar o uso do Windows Installer, baixe o `.msi`. Basta usar um dos dois instaladores.
2. Abra o arquivo na pasta de downloads e siga o assistente até concluir a instalação.
3. Procure **SciXML** no menu **Iniciar** e abra o aplicativo. Para usar a interface em português, selecione **Português (Brasil)** no seletor de idioma da barra superior.

Para abrir XMLs direto do Explorador de Arquivos, selecione os documentos, clique com o botão direito e escolha **Abrir com → SciXML**. Os documentos abrem em abas da mesma janela, inclusive se o SciXML já estiver aberto.

Se o Windows mostrar um aviso do SmartScreen ou bloquear a execução em um computador gerenciado, confira se o arquivo veio da [release oficial][release] e consulte sua equipe de TI. [Suporte da Microsoft sobre proteção de aplicativos][smartscreen]

## Usar a edição portátil no Windows

1. Baixe o [ZIP portátil][portable].
2. No Explorador de Arquivos, clique com o botão direito no ZIP, escolha **Extrair Tudo…** e selecione uma pasta em que você possa gravar arquivos. [Instruções da Microsoft para extrair um ZIP][unzip]
3. Abra a pasta extraída que contém `SciXML.exe`. Mantenha `xml-libxml2-helper.exe`, `scixml-packtools-validator.exe` e a pasta `resources` ao lado dele. Esses componentes são usados pela validação e pela prévia.
4. Dê dois cliques em `SciXML.exe` na pasta extraída. Com o Microsoft Edge WebView2 Runtime já instalado, essa edição pode ser usada sem configurar o SciXML no Windows nem obter privilégios de administrador. Se o runtime estiver ausente, use o instalador oficial ou peça à TI para instalá-lo. [Microsoft Edge WebView2 Runtime][webview]

Para atualizar a edição portátil, feche o SciXML, extraia o novo ZIP em outra pasta e execute o `SciXML.exe` dessa pasta. Guarde os XMLs e seus arquivos associados em uma pasta de trabalho própria para que possam ser abertos em qualquer versão.

### Conferir o ZIP baixado

Baixe também o [arquivo SHA-256][checksum]. Abra o PowerShell na pasta que contém o ZIP e execute o comando abaixo. [Referência do Get-FileHash][filehash]

```powershell
(Get-FileHash -Algorithm SHA256 -LiteralPath '.\SciXML-0.4.18-windows-x64-portable.zip').Hash
```

Compare o resultado com o código no início do arquivo `.sha256`. Maiúsculas e minúsculas são equivalentes. Se os códigos forem diferentes, baixe novamente o ZIP da [release oficial][release] antes de executá-lo.

## Abrir e editar um XML

- Use **Abrir…** para selecionar um ou vários XMLs, ou arraste os arquivos do Explorador para a janela. Use **Novo** para criar um XML em branco.
- Use **Indentar XML** para reformatar o documento inteiro. Use **Salvar** ou `Ctrl+S` no Windows para gravar as alterações.
- Passe o ponteiro sobre o editor e segure `Ctrl` enquanto gira a roda do mouse para aumentar ou diminuir a fonte. Dê dois cliques no nome da tag de abertura ou fechamento para selecionar o elemento inteiro, incluindo as duas tags e o conteúdo.
- Ao alterar o nome de uma tag de abertura que tem um par correspondente, o editor atualiza também a tag de fechamento. Com uma DTD ou esquema reconhecido, use `Ctrl+Espaço` dentro da tag para pedir sugestões de atributos ou dentro das aspas para ver valores definidos pelo esquema.
- Clique no **×** da aba para fechar um arquivo. Se houver alterações, escolha **Salvar**, **Não salvar** ou **Cancelar**. Ao fechar o aplicativo, o diálogo oferece **Salvar e fechar**, **Fechar sem salvar** ou **Cancelar** quando há arquivos com alterações pendentes.

Ao trocar o idioma, as abas e edições pendentes permanecem abertas. O SciXML revalida o XML ativo no idioma selecionado e revalida os demais quando você seleciona suas abas.

## Validar XML, JATS e SPS

1. Abra o artigo e clique em **Validar**. Se houver um problema de sintaxe XML, clique na linha correspondente em **Problemas**, corrija a sintaxe e execute a validação novamente.
2. Confira as etapas no painel **Framework de validação**. O SciXML reconhece o `DOCTYPE` do JATS Publishing e, no elemento `<article>`, o atributo `specific-use` que declara o perfil SPS.

   | Perfil do artigo | DTD de referência | Atributos do elemento `<article>` |
   | --- | --- | --- |
   | SPS 1.9 | JATS Publishing 1.1 | `dtd-version="1.1" specific-use="sps-1.9"` |
   | SPS 1.10 | JATS Publishing 1.3 | `dtd-version="1.3" specific-use="sps-1.10"` |

3. Revise o painel **Problemas**. Os diagnósticos aparecem em **Críticos**, **Erros**, **Avisos** e **Informações**, nessa ordem, quando houver ocorrências. O rótulo indica a origem, como **JATS 1.1**, **JATS 1.3** ou **SPS 1.10**. Clique em uma mensagem para ir à linha e à coluna indicadas. Para abrir o primeiro diagnóstico de uma etapa que apresenta problemas, clique nela no painel **Framework de validação**.
4. Depois das correções, salve o XML e clique em **Validar** novamente. Se uma etapa aparecer como **indisponível**, consulte sua mensagem em **Problemas** antes de concluir que o artigo foi validado.

Boa formação, conformidade com a DTD JATS e regras de publicação SPS são verificações independentes. Se o XML estiver bem formado, a etapa SPS pode rodar mesmo quando a DTD JATS aponta erros. Os perfis da tabela podem ser reconhecidos sem abrir um projeto. O SPS 1.10 usa o Packtools 4.19.5 incluído no pacote, inclusive na edição portátil, sem exigir uma instalação de Python. A etapa SPS 1.10 pode ser aprovada com avisos, que continuam visíveis em **Problemas**.

## Comparar dois XMLs no SciXML

1. Abra o primeiro XML, deixe a aba dele ativa e clique em **Comparar…**. Escolha o segundo XML para o painel da direita.
2. Role qualquer painel. O outro acompanha a posição correspondente. Clique em uma diferença na lista para ir ao trecho destacado nos dois painéis.
3. Edite o texto diretamente em qualquer lado. Para copiar uma diferença da direita para a esquerda, use **Aplicar** junto à diferença.
4. Use **Salvar** no painel do documento que deseja gravar. Isso salva somente aquele XML. Para gravar alterações nos dois, use o botão **Salvar** de cada painel.

## Mover uma aba entre janelas e monitores

1. Com os dois documentos abertos, arraste uma aba para fora da janela principal. Você também pode clicar com o botão direito no nome da aba e escolher **Abrir em nova janela**.
2. Mova a janela separada para o outro monitor ou posicione-a ao lado da principal. Ao iniciar o SciXML, a janela principal tenta se ajustar à área de trabalho do monitor em que está o ponteiro.
3. Para reunir as abas, arraste a aba da janela separada de volta para a barra de abas principal ou use **Voltar à janela principal** no menu da aba. A aba volta com as alterações pendentes e a posição do cursor. Se ela era a última aba da janela separada, essa janela fecha.

## Consultar a prévia SciELO

Com um artigo JATS aberto, clique em **Modo Autor → Prévia SciELO**. Para carregar figuras locais, mantenha os arquivos de imagem junto ao XML, nos caminhos relativos que o artigo referencia. A prévia pode exibir arquivos locais `.tif` e `.tiff` convertendo-os em PNG para exibição. Confira o contador de imagens carregadas e ignoradas na barra da prévia. Para voltar ao código, clique em **Código XML**.

[release]: https://github.com/rondinelisaad/o2xml/releases/tag/scixml-v0.4.18
[setup]: https://github.com/rondinelisaad/o2xml/releases/download/scixml-v0.4.18/SciXML_0.4.18_x64-setup.exe
[msi]: https://github.com/rondinelisaad/o2xml/releases/download/scixml-v0.4.18/SciXML_0.4.18_x64_en-US.msi
[portable]: https://github.com/rondinelisaad/o2xml/releases/download/scixml-v0.4.18/SciXML-0.4.18-windows-x64-portable.zip
[checksum]: https://github.com/rondinelisaad/o2xml/releases/download/scixml-v0.4.18/SciXML-0.4.18-windows-x64-portable.zip.sha256
[unzip]: https://support.microsoft.com/pt-br/windows/experience/storage-filemanagement/zip-and-unzip-files
[webview]: https://developer.microsoft.com/microsoft-edge/webview2/#download-section
[smartscreen]: https://support.microsoft.com/pt-br/windows/security/threat-malware-protection/protect-your-pc-from-unwanted-software
[filehash]: https://learn.microsoft.com/pt-br/powershell/module/microsoft.powershell.utility/get-filehash
