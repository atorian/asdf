import { Box, Text, render, useApp, useInput } from 'ink';
import TextInput from 'ink-text-input';
import { useEffect, useMemo, useState } from 'react';
import type { ProgressState, UsageStatusState } from './tuiState.js';
import { formatElapsed, formatProgressBar, formatProgressLabel, formatUsageStatus } from './tuiState.js';
import type { TokenUsage, TokenUsageTracker } from './tokenUsage.js';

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
    close(): void {
      // Each prompt owns its Ink instance and cleans it up after submit.
    },
  };
}
