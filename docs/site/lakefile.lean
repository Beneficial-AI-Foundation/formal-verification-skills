import Lake
open Lake DSL

require VersoBlueprint from git "https://github.com/leanprover/verso-blueprint"@"v4.30.0"

package FvsDocs where
  precompileModules := false
  leanOptions := #[⟨`experimental.module, true⟩]

@[default_target]
lean_lib FvsDocs where

lean_exe «fvs-docs-gen» where
  root := `FvsDocsMain
