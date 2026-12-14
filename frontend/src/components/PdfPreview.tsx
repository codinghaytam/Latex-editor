import { useEffect, useRef, useState } from "react";
import * as pdfjs from "pdfjs-dist";
import { apiClient } from "../api/client";

import pdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorker;

interface Props {
  project: string;
  tick: number;
}

export function PdfPreview({ project, tick }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [message, setMessage] = useState("Compile to see a preview.");
  const [pageCount, setPageCount] = useState(0);
  const [page, setPage] = useState(1);
  const pdfDataRef = useRef<ArrayBuffer | null>(null);

  useEffect(() => {
    setPage(1);
  }, [project, tick]);

  useEffect(() => {
    if (!project) return;
    let cancelled = false;
    (async () => {
      try {
        const url = apiClient.pdfUrl(project);
        const res = await fetch(url);
        if (!res.ok) {
          if (!cancelled) {
            setMessage("No PDF yet. Compile the project first.");
            setPageCount(0);
            pdfDataRef.current = null;
          }
          return;
        }
        const data = await res.arrayBuffer();
        if (cancelled) return;
        pdfDataRef.current = data;
        const doc = await pdfjs.getDocument({ data: data.slice(0) }).promise;
        if (cancelled) return;
        setPageCount(doc.numPages);
        setMessage("");
      } catch {
        if (!cancelled) {
          setMessage("Could not load the PDF preview.");
          setPageCount(0);
          pdfDataRef.current = null;
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [project, tick]);

  useEffect(() => {
    if (!pdfDataRef.current || pageCount === 0) return;
    let cancelled = false;
    (async () => {
      try {
        const doc = await pdfjs
          .getDocument({ data: pdfDataRef.current!.slice(0) })
          .promise;
        const pdfPage = await doc.getPage(Math.min(page, doc.numPages));
        if (cancelled) return;
        const canvas = canvasRef.current;
        const wrap = wrapRef.current;
        if (!canvas || !wrap) return;
        const base = pdfPage.getViewport({ scale: 1 });
        const width = Math.max(wrap.clientWidth - 24, 200);
        const scale = width / base.width;
        const viewport = pdfPage.getViewport({ scale });
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        await pdfPage.render({ canvasContext: ctx, viewport }).promise;
      } catch {
        if (!cancelled) setMessage("Could not load the PDF preview.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [page, pageCount, tick, project]);

  return (
    <div className="pdf-preview">
      {pageCount > 1 ? (
        <div className="pdf-pager">
          <button
            type="button"
            className="ghost tiny"
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            Prev
          </button>
          <span>
            {page} / {pageCount}
          </span>
          <button
            type="button"
            className="ghost tiny"
            disabled={page >= pageCount}
            onClick={() => setPage((p) => Math.min(pageCount, p + 1))}
          >
            Next
          </button>
        </div>
      ) : null}
      <div className="pdf-canvas-wrap" ref={wrapRef}>
        {message ? <div className="pdf-empty">{message}</div> : null}
        <canvas ref={canvasRef} style={{ display: message ? "none" : "block" }} />
      </div>
    </div>
  );
}
