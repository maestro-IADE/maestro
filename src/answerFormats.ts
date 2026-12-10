import { useEffect, useState } from "react";
import { ipc, type DocFile } from "./ipc";
import { formatFiles } from "./agentForm";

/** The 답변 형식 files, read once when the dialog opens (an empty list when the library can't be read). */
export function useAnswerFormats(): DocFile[] {
  const [files, setFiles] = useState<DocFile[]>([]);
  useEffect(() => {
    let live = true;
    ipc.libraryList().then((f) => live && setFiles(formatFiles(f))).catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  return files;
}
