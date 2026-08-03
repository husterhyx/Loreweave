; Loreweave keeps its user-created projects in %APPDATA%\Loreweave rather than
; Tauri's default %APPDATA%\com.loreweave.app location.
!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    SetShellVarContext current
    RmDir /r "$APPDATA\Loreweave"
  ${EndIf}
!macroend
