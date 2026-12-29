Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

rootDir = fso.GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = rootDir

nodeBin = "node"
bundledNode = fso.BuildPath(rootDir, "runtime\node.exe")
If fso.FileExists(bundledNode) Then
  nodeBin = """" & bundledNode & """"
End If

port = "4780"
cfgPath = fso.BuildPath(rootDir, "config\engines.json")
If fso.FileExists(cfgPath) Then
  On Error Resume Next
  Set cfgFile = fso.OpenTextFile(cfgPath, 1, False)
  cfgText = cfgFile.ReadAll
  cfgFile.Close
  Set re = New RegExp
  re.Pattern = """port""\s*:\s*(\d+)"
  Set matches = re.Execute(cfgText)
  If matches.Count > 0 Then
    port = matches(0).SubMatches(0)
  End If
  On Error GoTo 0
End If

url = "http://127.0.0.1:" & port

Function IsServerUp(targetUrl)
  On Error Resume Next
  Set http = CreateObject("MSXML2.XMLHTTP")
  http.Open "GET", targetUrl & "/api/status", False
  http.Send
  IsServerUp = (Err.Number = 0 And http.Status = 200)
  On Error GoTo 0
End Function

If Not fso.FolderExists(fso.BuildPath(rootDir, "node_modules")) Then
  MsgBox "首次运行尚未安装依赖（node_modules 不存在）。请先双击 start.bat 完成初始化。", vbExclamation, "FFmpeg 管理台"
  WScript.Quit 1
End If

If Not IsServerUp(url) Then
  shell.Run "cmd /c set UV_THREADPOOL_SIZE=32 && " & nodeBin & " """ & fso.BuildPath(rootDir, "server\index.js") & """", 0, False
  started = False
  For i = 1 To 45
    WScript.Sleep 200
    If IsServerUp(url) Then
      started = True
      Exit For
    End If
  Next
  If Not started Then
    MsgBox "后端服务未能在 " & url & " 启动。请检查 Node.js 是否可用、端口 " & port & " 是否被占用，或查看 data\logs\server.log。", vbCritical, "FFmpeg 管理台"
    WScript.Quit 1
  End If
End If

Function FindBrowser()
  candidates = Array( _
    shell.ExpandEnvironmentStrings("%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"), _
    shell.ExpandEnvironmentStrings("%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"), _
    shell.ExpandEnvironmentStrings("%ProgramFiles%\Google\Chrome\Application\chrome.exe"), _
    shell.ExpandEnvironmentStrings("%LocalAppData%\Google\Chrome\Application\chrome.exe") _
  )
  For Each p In candidates
    If fso.FileExists(p) Then
      FindBrowser = p
      Exit Function
    End If
  Next
  FindBrowser = ""
End Function

browser = FindBrowser()
If browser <> "" Then
  shell.Run """" & browser & """ --app=" & url, 1, False
Else
  shell.Run url, 1, False
End If
