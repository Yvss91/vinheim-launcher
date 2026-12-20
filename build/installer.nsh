; Vinheim Launcher : installer par-dessus une ancienne version sans
; « Echec de desinstallation des anciens fichiers d'application : 2 ».
;
; Cause : l'ancien desinstalleur (lance en silence par le nouvel installeur) abandonne avec le code 2
; quand il ne peut pas deplacer les fichiers de l'ancienne version :
;   - le launcher tourne encore, souvent EN ADMINISTRATEUR (un installeur sans droits admin ne le voit
;     pas / ne peut pas le fermer, ses fichiers restent verrouilles) ;
;   - ou l'ancienne version est dans un dossier protege (Program Files, installation « pour tous »).
; Relancer l'installeur en administrateur contourne le probleme : on le fait donc tout seul, mais
; seulement quand c'est necessaire, et on nettoie nous-memes l'ancienne version si son desinstalleur echoue.
; Les donnees du joueur (reglages dans %APPDATA%, carte dans le dossier de nanos world) ne sont jamais touchees :
; seuls les fichiers du programme (exe, dll, pak, resources, locales) sont supprimes.
;
; Uniquement des macros : ce fichier est inclus avant les en-tetes d'electron-builder (UAC, LogicLib),
; les macros ne sont developpees qu'a leur insertion, quand tout est defini.

; Ferme toutes les fenetres du launcher (processus Electron : meme nom d'exe). Pas l'installeur : autre nom.
!macro vhKillLauncher
  Push $9
  nsExec::Exec `"$SYSDIR\taskkill.exe" /F /IM "${APP_EXECUTABLE_FILENAME}"`
  Pop $9
  Pop $9
!macroend

; Relance l'installeur en administrateur (meme ligne de commande, silencieux compris) puis s'arrete,
; si on ne l'est pas deja. Refus de l'invite Windows : on continue sans droits.
!macro vhRelaunchElevated
  ${IfNot} ${UAC_IsAdmin}
  ${AndIfNot} ${UAC_IsInnerInstance}
    Push $0
    Push $1
    Push $2
    Push $3
    DetailPrint "Vinheim Launcher : droits administrateur necessaires pour remplacer l'ancienne version."
    ShowWindow $HWNDPARENT ${SW_HIDE}
    !insertmacro UAC_RunElevated
    ${If} $0 == 0
    ${AndIf} $1 == 1
      ; l'installeur administrateur a fait le travail : on rend son code de sortie
      SetErrorLevel $2
      Quit
    ${EndIf}
    ShowWindow $HWNDPARENT ${SW_SHOW}
    Pop $3
    Pop $2
    Pop $1
    Pop $0
  ${EndIf}
!macroend

; Supprime les fichiers du programme de l'ancienne version enregistree sous ROOT (SHELL_CONTEXT ou HKCU),
; jamais un dossier entier inconnu ; puis, si l'exe est toujours la (verrouille ou dossier protege),
; redemande les droits administrateur. Laisse le dossier dans $9 (l'appelant fait Pop $9).
!macro vhCleanOldDir ROOT
  Push $9
  ReadRegStr $9 ${ROOT} "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${If} $9 == ""
    StrCpy $9 $INSTDIR
  ${EndIf}
  ${If} $9 != ""
  ${AndIf} ${FileExists} "$9\${APP_EXECUTABLE_FILENAME}"
    DetailPrint "Vinheim Launcher : nettoyage direct de l'ancienne version ($9)."
    !insertmacro vhKillLauncher
    Sleep 1500
    Delete "$9\${APP_EXECUTABLE_FILENAME}"
    Delete "$9\${UNINSTALL_FILENAME}"
    Delete "$9\uninstallerIcon.ico"
    Delete "$9\*.dll"
    Delete "$9\*.pak"
    Delete "$9\*.bin"
    Delete "$9\*.dat"
    Delete "$9\vk_swiftshader_icd.json"
    Delete "$9\LICENSE.electron.txt"
    Delete "$9\LICENSES.chromium.html"
    RMDir /r "$9\resources"
    RMDir /r "$9\locales"
    RMDir "$9"
    ${If} ${FileExists} "$9\${APP_EXECUTABLE_FILENAME}"
      !insertmacro vhRelaunchElevated
      DetailPrint "Vinheim Launcher : ancienne version encore verrouillee, installation par-dessus."
    ${EndIf}
  ${EndIf}
!macroend

; Au demarrage de l'installeur (apres detection de l'ancienne installation, $INSTDIR pointe dessus) :
; ferme le launcher, et si l'ancienne version est verrouillee par un launcher administrateur ou rangee
; dans un dossier non modifiable, relance tout de suite l'installeur en administrateur.
!macro customInit
  !insertmacro vhKillLauncher
  ${If} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  ${AndIfNot} ${UAC_IsAdmin}
  ${AndIfNot} ${UAC_IsInnerInstance}
    Push $9
    Push $8
    StrCpy $8 "0"
    Sleep 800
    ; un launcher qui survit au taskkill tourne avec plus de droits que nous
    nsExec::Exec `"$SYSDIR\cmd.exe" /C "$SYSDIR\tasklist.exe" /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /FO CSV /NH | "$SYSDIR\findstr.exe" /I /C:"${APP_EXECUTABLE_FILENAME}"`
    Pop $9
    ${If} $9 == 0
      StrCpy $8 "1"
    ${EndIf}
    ; ancienne version dans un dossier ou l'on ne peut pas ecrire (Program Files...)
    ClearErrors
    FileOpen $9 "$INSTDIR\vinheim-test-ecriture.tmp" w
    ${If} ${Errors}
      StrCpy $8 "1"
    ${Else}
      FileClose $9
      Delete "$INSTDIR\vinheim-test-ecriture.tmp"
    ${EndIf}
    ClearErrors
    ${If} $8 == "1"
      !insertmacro vhRelaunchElevated
    ${EndIf}
    Pop $8
    Pop $9
  ${EndIf}
!macroend

; Ancien desinstalleur en echec (code non nul) ou introuvable : au lieu d'arreter l'installation,
; on supprime nous-memes les fichiers de l'ancienne version et on continue.
!macro customUnInstallCheck
  ${If} ${Errors}
  ${OrIf} $R0 != 0
    DetailPrint "Vinheim Launcher : ancien desinstalleur en echec (code $R0)."
    ClearErrors
    !insertmacro vhCleanOldDir SHELL_CONTEXT
    Pop $9
  ${EndIf}
  ClearErrors
!macroend

; Meme chose pour une ancienne installation « pour moi seulement » quand on installe « pour tous ».
!macro customUnInstallCheckCurrentUser
  ${If} ${Errors}
  ${OrIf} $R0 != 0
    DetailPrint "Vinheim Launcher : ancien desinstalleur (utilisateur) en echec (code $R0)."
    ClearErrors
    !insertmacro vhCleanOldDir HKCU
    ${IfNot} ${FileExists} "$9\${APP_EXECUTABLE_FILENAME}"
      DeleteRegKey HKCU "${UNINSTALL_REGISTRY_KEY}"
      DeleteRegKey HKCU "${INSTALL_REGISTRY_KEY}"
    ${EndIf}
    Pop $9
  ${EndIf}
  ClearErrors
!macroend
