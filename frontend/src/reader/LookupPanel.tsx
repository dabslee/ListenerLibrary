// What a word means (Wiktionary) and who or what it is (Wikipedia).

import { useEffect, useState } from 'react';
import { ErrorAlert } from '../components/PageParts';
import { cleanTerm, define, lookupLinks, summarize, type Meaning } from './lookup';
import ReaderPanel from './ReaderPanel';

type Answer<T> = { state: 'loading' } | { state: 'failed' } | { state: 'done'; value: T };

/** What `ask` says about `term`; asked again when `attempt` changes. */
function useAnswer<T>(ask: (term: string, signal: AbortSignal) => Promise<T>, term: string, attempt: number): Answer<T> {
  const key = `${attempt} ${term}`;
  const [answer, setAnswer] = useState<{ key: string; answer: Answer<T> } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const finish = (result: Answer<T>) => !controller.signal.aborted && setAnswer({ key, answer: result });
    ask(term, controller.signal).then(
      (value) => finish({ state: 'done', value }),
      (err: unknown) => {
        if (!controller.signal.aborted) console.error('Look up failed', err);
        finish({ state: 'failed' });
      },
    );
    return () => controller.abort();
  }, [ask, term, key]);
  return answer?.key === key ? answer.answer : { state: 'loading' };
}

function Meanings({ meanings }: { meanings: Meaning[] }) {
  return meanings.map(({ language, parts }) => (
    <section key={language} className="lookup-language">
      {language !== 'English' && <h3>{language}</h3>}
      {parts.map(({ part, senses }) => (
        <div key={part}>
          <p className="lookup-part">{part}</p>
          <ol>
            {senses.map((sense, i) => (
              <li key={i}>{sense}</li>
            ))}
          </ol>
        </div>
      ))}
    </section>
  ));
}

export function LookupPanel({ text, onClose }: { text: string; onClose: () => void }) {
  const term = cleanTerm(text);
  const [attempt, setAttempt] = useState(0);
  const meanings = useAnswer(define, term, attempt);
  const summary = useAnswer(summarize, term, attempt);

  const failed = meanings.state === 'failed' || summary.state === 'failed';
  const loading = meanings.state === 'loading' || summary.state === 'loading';
  const isEnglish = meanings.state === 'done' && meanings.value[0]?.language === 'English';
  const article = summary.state === 'done' ? summary.value : null;
  return (
    <ReaderPanel title={term} className="reader-lookup" onClose={onClose}>
      {meanings.state === 'done' && meanings.value.length > 0 && (
        <>
          <Meanings meanings={isEnglish ? meanings.value.slice(0, 1) : meanings.value} />
          {isEnglish && meanings.value.length > 1 && (
            <details>
              <summary>Other languages</summary>
              <Meanings meanings={meanings.value.slice(1)} />
            </details>
          )}
        </>
      )}
      {meanings.state === 'done' && !meanings.value.length && !loading && <p className="text-muted">No definition found</p>}
      {article && (
        <section className="lookup-article">
          <h3>{article.title}</h3>
          <p>{article.extract}</p>
          <p className="small text-muted">From Wikipedia</p>
        </section>
      )}
      {loading && (
        <p className="text-muted" role="status">
          Loading…
        </p>
      )}
      {failed && !loading && (
        <ErrorAlert message={navigator.onLine === false ? "You're offline." : "Couldn't look everything up."} onRetry={() => setAttempt((n) => n + 1)} />
      )}
      <p className="lookup-links">
        {lookupLinks(term).map(({ label, url }) => (
          <a key={label} className="btn btn-sm btn-secondary" href={url} target="_blank" rel="noopener noreferrer">
            {label}
          </a>
        ))}
      </p>
    </ReaderPanel>
  );
}
