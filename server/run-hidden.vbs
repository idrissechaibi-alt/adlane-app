' Lance la boucle du serveur adlane sans aucune fenetre (rien a fermer par erreur), puis rend la main tout de suite :
' la tache planifiee se termine, le serveur continue de tourner seul.
Set sh = CreateObject("WScript.Shell")
dir = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
sh.Run "node.exe --no-warnings """ & dir & "\run-server.mjs""", 0, False
