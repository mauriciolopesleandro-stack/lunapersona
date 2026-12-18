' Roda o iniciar.ps1 escondido (sem janela). A tarefa "Cleuza Bot PC" do
' Agendador chama isto ao entrar no Windows e a cada 5 minutos: se o bot
' estiver de pe, nao faz nada; se caiu, sobe de novo e pega o Telegram de volta.
' 18/12/2026: o node do bot herda o vigia.log aberto e trava o arquivo; ai o
' "cmd >> vigia.log" falhava e o iniciar.ps1 (e a Fanvue) nunca rodava. Agora,
' se o vigia.log estiver preso, grava no vigia-2.log; se esse tambem, roda sem log.
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)

Function Livre(p)
  On Error Resume Next
  Dim f
  Set f = fso.OpenTextFile(p, 8, True)
  If Err.Number = 0 Then
    f.Close
    Livre = True
  Else
    Livre = False
  End If
  Err.Clear
End Function

logf = dir & "\logs\vigia.log"
If Not Livre(logf) Then
  logf = dir & "\logs\vigia-2.log"
  If Not Livre(logf) Then logf = "nul"
End If
If logf = "nul" Then
  destino = "nul"
Else
  destino = """" & logf & """"
End If
sh.Run "cmd /c powershell -NoProfile -ExecutionPolicy Bypass -File """ & dir & "\iniciar.ps1"" >> " & destino & " 2>&1", 0, False
