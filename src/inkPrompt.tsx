import { Box, Text, render, useApp, useInput, useStdout } from 'ink';
import TextInput from 'ink-text-input';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ProgressState, UsageStatusState } from './tuiState.js';
import { formatElapsed, formatProgressBar, formatProgressLabel, formatUsageStatus } from './tuiState.js';
import type { TokenUsage, TokenUsageTracker } from './tokenUsage.js';
import type { SpecReviewComment } from './types.js';

export type InkPromptStatus = {
  provider: string;
  model: string;
  logPath: string;
  usageTracker: TokenUsageTracker;
};

export type InkPromptRequest = {
  title: string;
  question: string;
  rationale?: string;
  choices?: string[];
  progress?: ProgressState;
};

export type InkPickRequest = {
  title: string;
  question: string;
  rationale?: string;
  choices: string[];
  progress?: ProgressState;
};

export type InkPickResult = {
  index: number;
  choice: string;
} | null;

type InkPromptRendererOptions = {
  status: InkPromptStatus;
};

type PromptScreenProps = InkPromptRequest & {
  status: InkPromptStatus;
  onSubmit(value: string): void;
};

function usageStatus(status: InkPromptStatus, usage: TokenUsage): UsageStatusState {
  return {
    provider: status.provider,
    model: status.model,
    logPath: status.logPath,
    ...usage,
  };
}

function PromptScreen({ title, question, rationale, choices = [], progress, status, onSubmit }: PromptScreenProps) {
  const { exit } = useApp();
  const [value, setValue] = useState('');
  const [elapsed, setElapsed] = useState(0);
  const [usage, setUsage] = useState<TokenUsage>(() => status.usageTracker.snapshot());

  useEffect(() => {
    const interval = setInterval(() => setElapsed((current) => current + 1), 1000);
    const unsubscribe = status.usageTracker.subscribe(setUsage);
    return () => {
      clearInterval(interval);
      unsubscribe();
    };
  }, [status.usageTracker]);

  useInput((_input, key) => {
    if (key.ctrl && _input === 'c') {
      onSubmit('');
      exit();
    }
  });

  const statusLine = useMemo(() => formatUsageStatus(usageStatus(status, usage)), [status, usage]);
  const promptHint = choices.length > 0 ? 'Type a choice number, or write your own answer' : 'Write your answer';

  return (
    <Box flexDirection="column" minHeight={18}>
      <Box justifyContent="space-between" paddingX={1}>
        <Text color="cyan">asdf {title}</Text>
        <Text color="gray">time {formatElapsed(elapsed)}</Text>
      </Box>

      <Box paddingX={1} marginBottom={1}>
        <Text color="green">{progress ? formatProgressBar(progress) : '[------------------------]'}</Text>
        <Text color="white"> {progress ? formatProgressLabel(progress) : '0/0 answered'}</Text>
      </Box>

      <Box flexDirection="column" paddingX={2} marginBottom={1}>
        <Text color="white">{question}</Text>
        {rationale ? <Text color="gray">{rationale}</Text> : null}
      </Box>

      {choices.length > 0 ? (
        <Box flexDirection="column" paddingX={2} marginBottom={1}>
          {choices.map((choice, index) => (
            <Text key={`${choice}-${index}`} color="green">
              {index + 1}. {choice}
            </Text>
          ))}
        </Box>
      ) : null}

      <Box borderStyle="round" borderColor="gray" paddingX={1} marginX={1}>
        <Text color="gray">{promptHint}: </Text>
        <TextInput value={value} onChange={setValue} onSubmit={(answer) => {
          onSubmit(answer);
          exit();
        }} />
      </Box>

      <Box marginTop={1} paddingX={1}>
        <Text color="gray">{statusLine}</Text>
      </Box>
    </Box>
  );
}

type SelectScreenProps = InkPickRequest & {
  status: InkPromptStatus;
  onSubmit(result: InkPickResult): void;
};

function SelectScreen({ title, question, rationale, choices, progress, status, onSubmit }: SelectScreenProps) {
  const { exit } = useApp();
  const [highlighted, setHighlighted] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [usage, setUsage] = useState<TokenUsage>(() => status.usageTracker.snapshot());

  useEffect(() => {
    const interval = setInterval(() => setElapsed((current) => current + 1), 1000);
    const unsubscribe = status.usageTracker.subscribe(setUsage);
    return () => {
      clearInterval(interval);
      unsubscribe();
    };
  }, [status.usageTracker]);

  useInput((inputChar, key) => {
    if (key.ctrl && inputChar === 'c') {
      onSubmit(null);
      exit();
      return;
    }
    if (key.escape) {
      onSubmit(null);
      exit();
      return;
    }
    if (key.upArrow || inputChar === 'k') {
      setHighlighted((current) => (current === 0 ? choices.length - 1 : current - 1));
      return;
    }
    if (key.downArrow || inputChar === 'j') {
      setHighlighted((current) => (current === choices.length - 1 ? 0 : current + 1));
      return;
    }
    if (key.return) {
      onSubmit({ index: highlighted, choice: choices[highlighted] });
      exit();
      return;
    }
    if (/^[1-9]$/.test(inputChar)) {
      const digit = Number.parseInt(inputChar, 10);
      if (digit >= 1 && digit <= choices.length) {
        onSubmit({ index: digit - 1, choice: choices[digit - 1] });
        exit();
      }
    }
  });

  const statusLine = useMemo(() => formatUsageStatus(usageStatus(status, usage)), [status, usage]);

  return (
    <Box flexDirection="column" minHeight={18}>
      <Box justifyContent="space-between" paddingX={1}>
        <Text color="cyan">asdf {title}</Text>
        <Text color="gray">time {formatElapsed(elapsed)}</Text>
      </Box>

      <Box paddingX={1} marginBottom={1}>
        <Text color="green">{progress ? formatProgressBar(progress) : '[------------------------]'}</Text>
        <Text color="white"> {progress ? formatProgressLabel(progress) : '0/0 answered'}</Text>
      </Box>

      <Box flexDirection="column" paddingX={2} marginBottom={1}>
        <Text color="white">{question}</Text>
        {rationale ? <Text color="gray">{rationale}</Text> : null}
      </Box>

      <Box flexDirection="column" paddingX={2} marginBottom={1}>
        {choices.map((choice, index) => {
          const isActive = index === highlighted;
          return (
            <Text key={`${choice}-${index}`} color={isActive ? 'black' : 'green'} backgroundColor={isActive ? 'green' : undefined}>
              {isActive ? '> ' : '  '}{choice}
            </Text>
          );
        })}
      </Box>

      <Box paddingX={1} marginBottom={1}>
        <Text color="gray">↑/↓ to navigate, Enter to select, 1-9 quick pick, Esc to cancel</Text>
      </Box>

      <Box marginTop={1} paddingX={1}>
        <Text color="gray">{statusLine}</Text>
      </Box>
    </Box>
  );
}

export type SpecStreamSubscriber = {
  onChunk(chunk: string): void;
  onDone(): void;
};

export type SpecStream = {
  subscribe(subscriber: SpecStreamSubscriber): () => void;
};

export type SpecReviewResult =
  | { kind: 'approve'; spec: string }
  | { kind: 'request-changes'; comments: SpecReviewComment[]; spec: string }
  | { kind: 'cancel'; spec: string };

export type InkReviewRequest = {
  title: string;
  initialSpec: string;
  stream: SpecStream;
};

type ReviewScreenProps = InkReviewRequest & {
  status: InkPromptStatus;
  onResolve(result: SpecReviewResult): void;
};

function lineToCharOffset(lines: string[], lineIndex: number): number {
  let offset = 0;
  for (let i = 0; i < Math.min(lineIndex, lines.length); i += 1) {
    offset += lines[i].length + 1;
  }
  return offset;
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function SpecReviewScreen({ title, initialSpec, stream, status, onResolve }: ReviewScreenProps) {
  const { exit } = useApp();
  const { stdout } = useStdout();
  const [spec, setSpec] = useState(initialSpec);
  const [streamingDone, setStreamingDone] = useState(false);
  const [scrollOffset, setScrollOffset] = useState(0);
  const [inputValue, setInputValue] = useState('');
  const [comments, setComments] = useState<SpecReviewComment[]>([]);
  const [mode, setMode] = useState<'collecting' | 'finalizing'>('collecting');
  const [elapsed, setElapsed] = useState(0);
  const [usage, setUsage] = useState<TokenUsage>(() => status.usageTracker.snapshot());
  const stickToEndRef = useRef(true);

  useEffect(() => {
    const interval = setInterval(() => setElapsed((current) => current + 1), 1000);
    const unsubscribeUsage = status.usageTracker.subscribe(setUsage);
    return () => {
      clearInterval(interval);
      unsubscribeUsage();
    };
  }, [status.usageTracker]);

  useEffect(() => {
    const unsubscribe = stream.subscribe({
      onChunk: (chunk) => setSpec((prev) => prev + chunk),
      onDone: () => setStreamingDone(true),
    });
    return unsubscribe;
  }, [stream]);

  const lines = useMemo(() => spec.split('\n'), [spec]);
  const totalRows = stdout?.rows ?? 24;
  const viewportRows = Math.max(8, totalRows - 12);
  const maxScroll = Math.max(0, lines.length - viewportRows);
  const atEnd = scrollOffset >= maxScroll;

  useEffect(() => {
    if (stickToEndRef.current) {
      setScrollOffset(maxScroll);
    }
  }, [lines.length, viewportRows, maxScroll]);

  useEffect(() => {
    if (streamingDone && atEnd && mode === 'collecting') {
      setMode('finalizing');
    }
  }, [streamingDone, atEnd, mode]);

  const submitComment = (): void => {
    const trimmed = inputValue.trim();
    if (trimmed.length === 0) return;
    const lineAt = Math.min(lines.length, scrollOffset + viewportRows);
    const position = lineToCharOffset(lines, lineAt);
    setComments((current) => [...current, { text: trimmed, position }]);
    setInputValue('');
  };

  const scrollByLines = (delta: number): void => {
    setScrollOffset((current) => {
      const next = Math.max(0, Math.min(maxScroll, current + delta));
      stickToEndRef.current = next >= maxScroll;
      return next;
    });
  };

  useInput((char, key) => {
    if (key.ctrl && char === 'c') {
      onResolve({ kind: 'cancel', spec });
      exit();
      return;
    }

    if (mode === 'finalizing') {
      if (char === 'a' || char === 'A') {
        if (comments.length === 0) {
          onResolve({ kind: 'approve', spec });
        } else {
          onResolve({ kind: 'request-changes', comments, spec });
        }
        exit();
        return;
      }
      if (char === 'r' || char === 'R') {
        onResolve({ kind: 'request-changes', comments, spec });
        exit();
        return;
      }
      if (char === 'c' || char === 'C') {
        setMode('collecting');
        return;
      }
      if (char === 'q' || char === 'Q' || key.escape) {
        onResolve({ kind: 'cancel', spec });
        exit();
        return;
      }
      return;
    }

    if (key.escape) {
      if (inputValue.length > 0) {
        setInputValue('');
        return;
      }
      onResolve({ kind: 'cancel', spec });
      exit();
      return;
    }
    if (key.upArrow) { scrollByLines(-1); return; }
    if (key.downArrow) { scrollByLines(1); return; }
    if (key.pageUp) { scrollByLines(-viewportRows); return; }
    if (key.pageDown) { scrollByLines(viewportRows); return; }
    if (key.return) {
      if (inputValue.trim().length > 0) {
        submitComment();
        return;
      }
      if (streamingDone && atEnd) {
        setMode('finalizing');
      }
      return;
    }
    if (key.backspace || key.delete) {
      setInputValue((v) => v.slice(0, -1));
      return;
    }
    if (typeof char === 'string' && char.length === 1 && !key.ctrl && !key.meta) {
      setInputValue((v) => v + char);
    }
  });

  const headerStatus = streamingDone ? 'ready' : 'streaming...';
  const visible = lines.slice(scrollOffset, scrollOffset + viewportRows);
  const padCount = Math.max(0, viewportRows - visible.length);
  const lastVisible = Math.min(lines.length, scrollOffset + viewportRows);
  const progressPct = lines.length === 0 ? 0 : Math.round((lastVisible / lines.length) * 100);
  const statusLine = formatUsageStatus(usageStatus(status, usage));

  return (
    <Box flexDirection="column">
      <Box justifyContent="space-between" paddingX={1}>
        <Text color="cyan">asdf {title} ({headerStatus})</Text>
        <Text color="gray">time {formatElapsed(elapsed)}  {progressPct}%  lines {Math.min(scrollOffset + 1, lines.length)}-{lastVisible}/{lines.length}</Text>
      </Box>
      <Box borderStyle="single" borderColor="gray" flexDirection="column" paddingX={1} height={viewportRows + 2}>
        {visible.map((line, idx) => (
          <Text key={`v-${scrollOffset}-${idx}`}>{line.length === 0 ? ' ' : line}</Text>
        ))}
        {Array.from({ length: padCount }).map((_, idx) => (
          <Text key={`pad-${idx}`}> </Text>
        ))}
      </Box>
      {comments.length > 0 ? (
        <Box paddingX={1}>
          <Text color="yellow">Comments ({comments.length}): {comments.map((c, i) => `[${i + 1}@${c.position}] ${truncate(c.text, 30)}`).join('  ')}</Text>
        </Box>
      ) : null}
      {mode === 'collecting' ? (
        <Box flexDirection="column" paddingX={1}>
          <Box>
            <Text color="green">Comment &gt; </Text>
            <Text>{inputValue}</Text>
            <Text color="gray">█</Text>
          </Box>
          <Text color="gray">↑/↓ scroll, PgUp/PgDn page, Enter submit comment{streamingDone && atEnd ? ' (empty Enter → finalize)' : ''}, Esc cancel</Text>
        </Box>
      ) : (
        <Box flexDirection="column" paddingX={1}>
          <Text color="green">End of spec reached.</Text>
          {comments.length === 0 ? (
            <Text>[A] Approve and save  [R] Request changes (no comments)  [C] Add a comment  [Q] Cancel</Text>
          ) : (
            <Text>[R] Request changes ({comments.length} comments)  [C] Add another comment  [Q] Cancel</Text>
          )}
        </Box>
      )}
      <Box paddingX={1}>
        <Text color="gray">{statusLine}</Text>
      </Box>
    </Box>
  );
}

export function createInkPromptRenderer(options: InkPromptRendererOptions) {
  return {
    async ask(request: InkPromptRequest): Promise<string> {
      let submitted = '';
      const instance = render(
        <PromptScreen
          {...request}
          status={options.status}
          onSubmit={(answer) => {
            submitted = answer.trim();
          }}
        />,
        {
          exitOnCtrlC: false,
          patchConsole: true,
          alternateScreen: true,
          incrementalRendering: true,
        },
      );

      await instance.waitUntilExit();
      instance.cleanup();
      return submitted;
    },
    async pick(request: InkPickRequest): Promise<InkPickResult> {
      let result: InkPickResult = null;
      const instance = render(
        <SelectScreen
          {...request}
          status={options.status}
          onSubmit={(value) => {
            result = value;
          }}
        />,
        {
          exitOnCtrlC: false,
          patchConsole: true,
          alternateScreen: true,
          incrementalRendering: true,
        },
      );

      await instance.waitUntilExit();
      instance.cleanup();
      return result;
    },
    async reviewSpec(request: InkReviewRequest): Promise<SpecReviewResult> {
      let result: SpecReviewResult = { kind: 'cancel', spec: request.initialSpec };
      const instance = render(
        <SpecReviewScreen
          {...request}
          status={options.status}
          onResolve={(value) => {
            result = value;
          }}
        />,
        {
          exitOnCtrlC: false,
          patchConsole: true,
          alternateScreen: true,
          incrementalRendering: true,
        },
      );

      await instance.waitUntilExit();
      instance.cleanup();
      return result;
    },
    close(): void {
      // Each prompt owns its Ink instance and cleans it up after submit.
    },
  };
}
