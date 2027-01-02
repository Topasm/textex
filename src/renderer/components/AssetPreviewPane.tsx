import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronLeft, ChevronRight, ImagePlus } from 'lucide-react'
import { Document, Page, pdfjs } from 'react-pdf'
import pdfjsWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import '../platform/readableStreamAsyncIterator'
import { hasNativeErrorCode, nativeErrorData } from '../../shared/appError'
import { insertFigure, isPdfAsset } from '../services/assetPreview'
import { isTexFilePath } from '../services/defaultTexFile'
import { describeNativeError } from '../services/nativeErrors'
import { PDFJS_OPTIONS } from '../services/pdfjsOptions'
import { projectPathKey } from '../services/projectIndex'
import { useContainerSize } from '../hooks/preview/useContainerSize'
import { useEditorStore } from '../store/useEditorStore'
import { useProjectStore } from '../store/useProjectStore'
import { ICON_SIZE } from './ui/IconSystem'
import './AssetPreviewPane.css'

pdfjs.GlobalWorkerOptions.workerSrc = pdfjsWorkerUrl

function parentDirectory(filePath: string): string {
  return filePath.slice(0, Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\')))
}

/** Shows a project image or PDF in the editor's place. The file is never edited here. */
export function AssetPreviewPane({ filePath }: { filePath: string }) {
  const { t } = useTranslation()
  const name = filePath.slice(parentDirectory(filePath).length + 1)
  const isPdf = isPdfAsset(filePath)
  const canInsert = useEditorStore((state) =>
    Boolean(state.activeFilePath && isTexFilePath(state.activeFilePath))
  )
  // Experiments overwrite their figures, so reload when the folder changes.
  const folderVersion = useProjectStore(
    (state) => state.directoryRefreshVersions[projectPathKey(parentDirectory(filePath))] ?? 0
  )
  const rootTree = useProjectStore((state) =>
    state.projectRoot &&
    projectPathKey(state.projectRoot) === projectPathKey(parentDirectory(filePath))
      ? state.directoryTree
      : null
  )
  const [data, setData] = useState<string | null>(null)
  const [failure, setFailure] = useState<{ reason: unknown } | null>(null)
  const [page, setPage] = useState(1)
  const [pageCount, setPageCount] = useState(0)
  const bodyRef = useRef<HTMLDivElement>(null)
  const { containerWidth } = useContainerSize(bodyRef)

  useEffect(() => {
    let cancelled = false
    window.api
      .readFileBase64(filePath)
      .then((file) => {
        if (cancelled) return
        setData(file.data)
        setFailure(null)
      })
      .catch((reason: unknown) => {
        if (cancelled) return
        setData(null)
        setFailure({ reason })
      })
    return () => {
      cancelled = true
    }
  }, [filePath, folderVersion, rootTree])

  const loading = <p role="status">{t('imagePreview.loading')}</p>
  const failed = <p role="alert">{t('imagePreview.failed')}</p>

  return (
    <section className="asset-preview" aria-label={t('imagePreview.label', { name })}>
      <header className="asset-preview__header">
        <span className="asset-preview__name" title={filePath}>
          {name}
        </span>
        {isPdf && pageCount > 1 && (
          <span className="asset-preview__pages">
            <button
              type="button"
              className="workspace-button workspace-button-icon"
              aria-label={t('imagePreview.previousPage')}
              title={t('imagePreview.previousPage')}
              disabled={page <= 1}
              onClick={() => setPage(page - 1)}
            >
              <ChevronLeft size={ICON_SIZE.control} aria-hidden="true" />
            </button>
            <span role="status">{t('imagePreview.pageOf', { page, total: pageCount })}</span>
            <button
              type="button"
              className="workspace-button workspace-button-icon"
              aria-label={t('imagePreview.nextPage')}
              title={t('imagePreview.nextPage')}
              disabled={page >= pageCount}
              onClick={() => setPage(page + 1)}
            >
              <ChevronRight size={ICON_SIZE.control} aria-hidden="true" />
            </button>
          </span>
        )}
        <button
          type="button"
          className="workspace-button"
          disabled={!canInsert}
          title={canInsert ? undefined : t('fileTree.insertFigureNeedsTex')}
          onClick={() => insertFigure(filePath)}
        >
          <ImagePlus size={ICON_SIZE.compact} aria-hidden="true" />
          {t('fileTree.insertFigure')}
        </button>
      </header>
      <div className="asset-preview__body" ref={bodyRef}>
        {failure ? (
          <p role="alert">
            {hasNativeErrorCode(failure.reason, 'fileTooLarge')
              ? t('imagePreview.tooLarge', nativeErrorData(failure.reason))
              : describeNativeError(failure.reason)}
          </p>
        ) : data === null ? (
          loading
        ) : isPdf ? (
          <Document
            file={data}
            options={PDFJS_OPTIONS}
            loading={loading}
            error={failed}
            onLoadSuccess={(document) => {
              setPageCount(document.numPages)
              setPage((current) => Math.min(current, document.numPages))
            }}
          >
            {containerWidth !== null && (
              <Page
                pageNumber={page}
                width={Math.max(containerWidth, 120)}
                renderTextLayer={false}
                renderAnnotationLayer={false}
                loading={loading}
              />
            )}
          </Document>
        ) : (
          <img
            src={data}
            alt={name}
            onError={() => setFailure({ reason: t('imagePreview.failed') })}
          />
        )}
      </div>
    </section>
  )
}
