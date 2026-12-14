import { ChevronLeft, ChevronRight, Download, ExternalLink, MoveHorizontal, Minus, Plus } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import * as pdfjs from "pdfjs-dist";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { apiClient } from "../api/client";

import pdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorker;

interface Props {
  project: string;
  tick: number;
  compiling?: boolean;
}

type Zoom = "fit" | number;

const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];
const WRAP_PADDING = 24; // matches .pdf-canvas-wrap horizontal padding (12px * 2)
const RESIZE_DEBOUNCE_MS = 80;

function isCancelled(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { name?: string }).name === "RenderingCancelledException"
  );
}

export function PdfPreview({ project, tick, compiling = false }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const docRef = useRef<PDFDocumentProxy | null>(null);
  const renderTaskRef = useRef<RenderTask | null>(null);
  const loadGenRef = useRef(0);
  const renderGenRef = useRef(0);
  const lastScaleRef = useRef(1);
  const scrollTopOnRenderRef = useRef(false);

  const [message, setMessage] = useState("Compile to see a preview.");
  const [numPages, setNumPages] = useState(0);
  const [page, setPage] = useState(1);
  const [pageDraft, setPageDraft] = useState("1");
  const [zoom, setZoom] = useState<Zoom>("fit");
  const [docVersion, setDocVersion] = useState(0);
  const [rendered, setRendered] = useState(false);
  const [containerWidth, setContainerWidth] = useState(0);

  const cancelRender = () => {
    renderTaskRef.current?.cancel();
    renderTaskRef.current = null;
  };

  // Reset everything when the project changes (page 1, top of document).
  useEffect(() => {
    cancelRender();
    void docRef.current?.destroy();
    docRef.current = null;
    setNumPages(0);
    setPage(1);
    setRendered(false);
    setMessage(project ? "Loading preview…" : "Compile to see a preview.");
    if (wrapRef.current) wrapRef.current.scrollTop = 0;
  }, [project]);

  // Destroy on unmount.
  useEffect(
    () => () => {
      cancelRender();
      void docRef.current?.destroy();
      docRef.current = null;
    },
    []
  );

  // Fetch + parse the PDF once per (project, tick).
  useEffect(() => {
    if (!project) return;
    const gen = ++loadGenRef.current;
    const ctrl = new AbortController();
    (async () => {
      try {
        const res = await fetch(apiClient.pdfUrl(project), {
          cache: "no-store",
          signal: ctrl.signal,
        });
        if (gen !== loadGenRef.current) return;
        if (!res.ok) {
          // Keep showing the previous good PDF if we have one.
          if (!docRef.current) {
            setMessage("No PDF yet. Compile the project first.");
            setNumPages(0);
          }
          return;
        }
        const data = await res.arrayBuffer();
        if (gen !== loadGenRef.current) return;
        const doc = await pdfjs.getDocument({ data }).promise;
        if (gen !== loadGenRef.current) {
          void doc.destroy();
          return;
        }
        const prev = docRef.current;
        cancelRender();
        docRef.current = doc;
        if (prev) void prev.destroy();
        setNumPages(doc.numPages);
        setPage((p) => Math.min(Math.max(1, p), doc.numPages));
        setMessage("");
        setDocVersion((v) => v + 1);
      } catch (err) {
        if (ctrl.signal.aborted || gen !== loadGenRef.current) return;
        if (!docRef.current) {
          setMessage("Could not load the PDF preview.");
          setNumPages(0);
        }
        console.warn("PDF load failed", err);
      }
    })();
    return () => ctrl.abort();
  }, [project, tick]);

  // Watch the container size so Fit Width re-renders crisply while dragging panels.
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap || typeof ResizeObserver === "undefined") return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    setContainerWidth(wrap.clientWidth);
    const ro = new ResizeObserver(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => setContainerWidth(wrap.clientWidth), RESIZE_DEBOUNCE_MS);
    });
    ro.observe(wrap);
    return () => {
      if (timer) clearTimeout(timer);
      ro.disconnect();
    };
  }, []);

  useEffect(() => {
    setPageDraft(String(page));
  }, [page]);

  const fitWidth = zoom === "fit" ? containerWidth : 0;

  // Render the current page offscreen, then blit to the visible canvas (no flicker).
  useEffect(() => {
    const doc = docRef.current;
    if (!doc || numPages === 0) return;
    const gen = ++renderGenRef.current;
    cancelRender();
    (async () => {
      try {
        const pageNum = Math.min(Math.max(1, page), doc.numPages);
        const pdfPage = await doc.getPage(pageNum);
        if (gen !== renderGenRef.current || docRef.current !== doc) return;
        const wrap = wrapRef.current;
        const canvas = canvasRef.current;
        if (!wrap || !canvas) return;

        const base = pdfPage.getViewport({ scale: 1 });
        const avail = Math.max((wrap.clientWidth || 300) - WRAP_PADDING, 160);
        const scale = zoom === "fit" ? avail / base.width : zoom;
        lastScaleRef.current = scale;
        const dpr = window.devicePixelRatio || 1;
        const viewport = pdfPage.getViewport({ scale: scale * dpr });

        const off = document.createElement("canvas");
        off.width = Math.max(1, Math.floor(viewport.width));
        off.height = Math.max(1, Math.floor(viewport.height));
        const offCtx = off.getContext("2d");
        if (!offCtx) return;

        const task = pdfPage.render({ canvasContext: offCtx, viewport });
        renderTaskRef.current = task;
        await task.promise;
        if (renderTaskRef.current === task) renderTaskRef.current = null;
        if (gen !== renderGenRef.current) return;

        const scrollTop = wrap.scrollTop;
        const scrollLeft = wrap.scrollLeft;
        if (canvas.width !== off.width) canvas.width = off.width;
        if (canvas.height !== off.height) canvas.height = off.height;
        canvas.style.width = `${off.width / dpr}px`;
        canvas.style.height = `${off.height / dpr}px`;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(off, 0, 0);
        if (scrollTopOnRenderRef.current) {
          scrollTopOnRenderRef.current = false;
          wrap.scrollTop = 0;
        } else {
          wrap.scrollTop = scrollTop;
          wrap.scrollLeft = scrollLeft;
        }
        setRendered(true);
        setMessage("");
      } catch (err) {
        if (isCancelled(err) || gen !== renderGenRef.current) return;
        console.warn("PDF render failed", err);
        if (!rendered) setMessage("Could not render the PDF preview.");
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docVersion, page, zoom, fitWidth, numPages]);

  const goTo = useCallback(
    (target: number) => {
      if (numPages === 0) return;
      const next = Math.min(Math.max(1, Math.round(target)), numPages);
      if (next !== page) {
        scrollTopOnRenderRef.current = true;
        setPage(next);
      } else {
        setPageDraft(String(next));
      }
    },
    [numPages, page]
  );

  const zoomBy = (dir: 1 | -1) => {
    const current = zoom === "fit" ? lastScaleRef.current : zoom;
    let next: number;
    if (dir > 0) {
      next = ZOOM_STEPS.find((z) => z > current + 0.001) ?? 4;
    } else {
      next = [...ZOOM_STEPS].reverse().find((z) => z < current - 0.001) ?? 0.5;
    }
    setZoom(next);
  };

  const zoomLabel = zoom === "fit" ? "Fit" : `${Math.round(zoom * 100)}%`;
  const hasPdf = numPages > 0;
  const downloadName = `${project || "document"}.pdf`;

  return (
    <div className="pdf-preview" aria-busy={compiling}>
      <div className="pdf-toolbar">
        <div className="pdf-toolbar-group">
          <button
            type="button"
            className="ghost tiny"
            disabled={!hasPdf || page <= 1}
            onClick={() => goTo(page - 1)}
            title="Previous page"
          >
            <ChevronLeft />
          </button>
          <span className="pdf-page-indicator">
            <input
              className="pdf-page-input"
              type="text"
              inputMode="numeric"
              aria-label="Page number"
              value={hasPdf ? pageDraft : ""}
              disabled={!hasPdf}
              onChange={(e) => setPageDraft(e.target.value.replace(/[^0-9]/g, ""))}
              onBlur={() => goTo(Number(pageDraft) || page)}
              onKeyDown={(e) => {
                if (e.key === "Enter") goTo(Number(pageDraft) || page);
                if (e.key === "Escape") setPageDraft(String(page));
              }}
            />
            <span>/ {hasPdf ? numPages : "–"}</span>
          </span>
          <button
            type="button"
            className="ghost tiny"
            disabled={!hasPdf || page >= numPages}
            onClick={() => goTo(page + 1)}
            title="Next page"
          >
            <ChevronRight />
          </button>
        </div>

        <div className="pdf-toolbar-group">
          <button
            type="button"
            className="ghost tiny"
            disabled={!hasPdf}
            onClick={() => zoomBy(-1)}
            title="Zoom out"
          >
            <Minus />
          </button>
          <span className="pdf-zoom-label">{zoomLabel}</span>
          <button
            type="button"
            className="ghost tiny"
            disabled={!hasPdf}
            onClick={() => zoomBy(1)}
            title="Zoom in"
          >
            <Plus />
          </button>
          <button
            type="button"
            className={`ghost tiny${zoom === "fit" ? " active" : ""}`}
            disabled={!hasPdf}
            onClick={() => setZoom("fit")}
            title="Fit width"
          >
            <MoveHorizontal />
          </button>
        </div>

        <span className="pdf-toolbar-spacer" />


        <div className="pdf-toolbar-group">
          <a
            className={`pdf-link-btn${hasPdf ? "" : " disabled"}`}
            href={hasPdf ? apiClient.pdfUrl(project, tick) : undefined}
            download={downloadName}
            aria-disabled={!hasPdf}
            title="Download PDF"
          >
            <Download />
          </a>
          <a
            className={`pdf-link-btn${hasPdf ? "" : " disabled"}`}
            href={hasPdf ? apiClient.pdfUrl(project, tick) : undefined}
            target="_blank"
            rel="noopener noreferrer"
            aria-disabled={!hasPdf}
            title="Open PDF in a new tab"
          >
            <ExternalLink />
          </a>
        </div>
      </div>
      <div className="pdf-canvas-wrap" ref={wrapRef}>
        {message && !rendered ? <div className="pdf-empty">{message}</div> : null}
        <canvas
          ref={canvasRef}
          className="pdf-canvas"
          style={{ display: rendered && hasPdf ? "block" : "none" }}
        />
      </div>
    </div>
  );
}
