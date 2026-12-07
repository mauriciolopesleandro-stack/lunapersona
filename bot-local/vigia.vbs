' Roda o iniciar.ps1 escondido (sem janela). A tarefa "Cleuza Bot PC" do
' Agendador chama isto ao entrar no Windows e a cada 5 minutos: se o bot
' estiver de pe, nao faz nada; se caiu, sobe de novo e pega o Telegram de volta.
Set sh = CreateObject("WScript.Shell")
dir = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
sh.Run "cmd /c powershell -NoProfile -ExecutionPolicy Bypass -File """ & dir & "\iniciar.ps1"" >> """ & dir & "\logs\vigia.log"" 2>&1", 0, False
