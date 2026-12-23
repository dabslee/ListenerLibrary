// The book of an audiobook playlist, for its owner: add the EPUB, see how far
// it is lined up with the audio, download, replace or remove it.

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Button, Modal } from 'react-bootstrap';
import { ApiError } from '../../api/client';
import { deleteEbook, ebookDownloadUrl, ebookUrl, getEbook, transcribeForEbook } from '../../api/endpoints';
import type { Ebook, PlaylistRef } from '../../api/types';
import { uploadWithProgress } from '../../lib/upload';
import { usePolling } from '../../lib/usePolling';
import { countStatuses } from '../../player/readalong';
import FieldErrors, { errorProps } from '../FieldErrors';
import { ErrorAlert } from '../PageParts';
import { useToast } from '../Toasts';

const POLL_MS = 15_000;
/** While there are tracks to line up, which asking makes the server go on with. */
const ALIGN_POLL_MS = 2000;

const chapters = (n: number) => `${n} ${n === 1 ? 'chapter' : 'chapters'}`;

function EbookStatus({ ebook, onTranscribe }: { ebook: Ebook; onTranscribe: () => Promise<void> }) {
  const { ready, aligning, waiting, missing, unmatched } = countStatuses(ebook);
  const [busy, setBusy] = useState(false);
  const isWrong = unmatched > 0 && !ready && !aligning && !waiting;
  return (
    <ul className="ebook-status">
      <li>
        <i className="fas fa-check" aria-hidden="true"></i>
        {ready} of {chapters(ebook.tracks.length)} synced
      </li>
      {aligning > 0 && (
        <li>
          <i className="fas fa-spinner fa-spin" aria-hidden="true"></i>
          {chapters(aligning)} syncing
        </li>
      )}
      {waiting > 0 && (
        <li>
          <i className="fas fa-hourglass-half" aria-hidden="true"></i>
          {chapters(waiting)} waiting for a transcript
        </li>
      )}
      {missing > 0 && (
        <li>
          <i className="fas fa-circle-exclamation" aria-hidden="true"></i>
          <span>
            {chapters(missing)} without a transcript{' '}
            <button
              type="button"
              className="btn btn-link p-0 align-baseline"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void onTranscribe().finally(() => setBusy(false));
              }}
            >
              Transcribe
            </button>
          </span>
        </li>
      )}
      {unmatched > 0 && (
        <li>
          <i className="fas fa-circle-question" aria-hidden="true"></i>
          {isWrong ? "The audio doesn't match this EPUB" : `${chapters(unmatched)} not in the EPUB`}
        </li>
      )}
    </ul>
  );
}

function UploadForm({ playlistId, replacing, onBusy, onUploaded }: {
  playlistId: number;
  replacing: boolean;
  onBusy: (busy: boolean) => void;
  onUploaded: (ebook: Ebook) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [errors, setErrors] = useState<string[]>();
  const [percent, setPercent] = useState<number | null>(null);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  const busy = percent !== null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!file || busy) return;
    const controller = new AbortController();
    abort.current = controller;
    const form = new FormData();
    form.set('file', file);
    setErrors(undefined);
    setPercent(0);
    onBusy(true);
    try {
      const { ebook } = await uploadWithProgress<{ ebook: Ebook }>(
        ebookUrl(playlistId),
        form,
        (p) => p.fraction !== null && setPercent(Math.round(p.fraction * 100)),
        controller.signal,
      );
      onUploaded(ebook);
    } catch (err) {
      if (controller.signal.aborted) return;
      setErrors(err instanceof ApiError ? err.allMessages : ["Couldn't upload the EPUB."]);
    }
    setPercent(null);
    onBusy(false);
  };

  return (
    <form onSubmit={submit} aria-busy={busy}>
      <label htmlFor="ebook-file" className={replacing ? 'form-label' : 'visually-hidden'}>
        {replacing ? 'Replace' : 'EPUB file'}
      </label>
      <div className="d-flex gap-2">
        <input
          type="file"
          id="ebook-file"
          className="form-control"
          accept=".epub,application/epub+zip"
          disabled={busy}
          onChange={(e) => {
            setFile(e.target.files?.[0] ?? null);
            setErrors(undefined);
          }}
          {...errorProps('ebook-file', errors)}
        />
        <button type="submit" className="btn btn-primary flex-shrink-0" disabled={!file || busy}>
          {!busy ? 'Upload' : percent! < 100 ? `${percent}%` : 'Reading…'}
        </button>
      </div>
      <FieldErrors id="ebook-file" messages={errors} />
    </form>
  );
}

interface Props {
  /** The playlist whose book to show; null hides the dialog. */
  playlist: PlaylistRef | null;
  onHide(): void;
  /** The playlist has this book now, or none any more. */
  onChange(ebookId: number | null): void;
}

export default function EbookModal({ playlist, onHide, onChange }: Props) {
  const toast = useToast();
  const id = playlist?.id;
  /** undefined until it is loaded. */
  const [ebook, setEbook] = useState<Ebook | null>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (id === undefined) return;
    const controller = new AbortController();
    setFailed(false);
    setEbook(undefined);
    getEbook(id, { signal: controller.signal })
      .then((res) => setEbook(res.ebook))
      .catch(() => !controller.signal.aborted && setFailed(true));
    return () => controller.abort();
  }, [id, attempt]);

  const { aligning = 0, waiting = 0 } = ebook ? countStatuses(ebook) : {};
  const fetchEbook = useCallback(() => getEbook(id!), [id]);
  const invalidate = usePolling(
    id !== undefined && aligning + waiting > 0 && !busy,
    aligning ? ALIGN_POLL_MS : POLL_MS,
    fetchEbook,
    (res) => setEbook(res.ebook),
  );

  const transcribe = async () => {
    try {
      const res = await transcribeForEbook(id!);
      invalidate();
      setEbook(res.ebook);
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Couldn't request the transcripts.", 'error');
    }
  };

  const remove = async () => {
    if (!window.confirm("Remove this EPUB? Everyone's highlights and notes in it are deleted too.")) return;
    setBusy(true);
    try {
      await deleteEbook(id!);
      invalidate();
      setEbook(null);
      onChange(null);
      toast('EPUB removed.', 'success');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Couldn't remove the EPUB.", 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal show={playlist !== null} onHide={busy ? undefined : onHide} centered aria-labelledby="ebook-modal-label">
      <Modal.Header closeButton={!busy}>
        <Modal.Title as="h5" id="ebook-modal-label">
          EPUB
        </Modal.Title>
      </Modal.Header>
      <Modal.Body>
        {failed ? (
          <ErrorAlert message="Couldn't load the EPUB." onRetry={() => setAttempt((n) => n + 1)} />
        ) : ebook === undefined ? (
          <p className="text-muted mb-0">Loading…</p>
        ) : (
          <>
            {ebook && (
              <>
                <div className="fw-semibold">{ebook.title || 'Untitled'}</div>
                {ebook.author && <div className="text-muted">{ebook.author}</div>}
                <EbookStatus ebook={ebook} onTranscribe={transcribe} />
              </>
            )}
            {id !== undefined && (
              <UploadForm
                key={ebook?.id ?? 'new'}
                playlistId={id}
                replacing={!!ebook}
                onBusy={setBusy}
                onUploaded={(uploaded) => {
                  invalidate();
                  setEbook(uploaded);
                  onChange(uploaded.id);
                  toast('EPUB added.', 'success');
                }}
              />
            )}
          </>
        )}
      </Modal.Body>
      {ebook && (
        <Modal.Footer>
          {/* A real link: the attachment response doesn't leave the page. */}
          <Button variant="outline-secondary" href={ebookDownloadUrl(ebook.id)} disabled={busy} className="me-auto">
            Download
          </Button>
          <Button variant="outline-danger" onClick={remove} disabled={busy}>
            Remove
          </Button>
        </Modal.Footer>
      )}
    </Modal>
  );
}
