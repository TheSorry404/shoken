import React from 'react';
import { Cpu, Layers } from 'lucide-react';

interface ProviderLogoProps {
  id: string;
  size?: number;
  className?: string;
}

interface LogoEntry {
  src: string;
  mono?: boolean;
}

function resolveLogo(id: string): LogoEntry | null {
  const key = id.toLowerCase();
  if (key.includes('openai') || key === 'gpt') return { src: '/logos/openai.svg', mono: true };
  if (key.includes('anthropic') || key.includes('claude')) return { src: '/logos/anthropic.svg' };
  if (key.includes('gemini') || key.includes('google')) return { src: '/logos/gemini.svg' };
  if (key.includes('xai') || key.includes('grok')) return { src: '/logos/xai.svg', mono: true };
  if (key.includes('openrouter')) return { src: '/logos/openrouter.svg', mono: true };
  if (key.includes('deepseek')) return { src: '/logos/deepseek.svg' };
  if (key.includes('qwen') || key.includes('dashscope')) return { src: '/logos/qwen.svg' };
  if (key.includes('moonshot') || key.includes('kimi')) return { src: '/logos/moonshot.svg', mono: true };
  if (key.includes('doubao') || key.includes('volc')) return { src: '/logos/doubao.svg' };
  if (key.includes('zhipu') || key.includes('glm')) return { src: '/logos/zhipu.svg' };
  if (key.includes('minimax')) return { src: '/logos/minimax.svg' };
  if (key.includes('hunyuan')) return { src: '/logos/hunyuan.svg' };
  if (key.includes('silicon')) return { src: '/logos/siliconflow.svg' };
  if (key.includes('ollama')) return { src: '/logos/ollama.svg', mono: true };
  if (key.includes('vllm')) return { src: '/logos/vllm.svg' };
  return null;
}

export const ProviderLogo: React.FC<ProviderLogoProps> = ({ id, size = 20, className = '' }) => {
  const key = id.toLowerCase();
  if (key === 'demo' || key.includes('shoken')) {
    return <Layers style={{ width: size, height: size }} className={className} aria-hidden="true" />;
  }

  const entry = resolveLogo(key);
  if (!entry) {
    return <Cpu style={{ width: size, height: size }} className={className} aria-hidden="true" />;
  }

  return (
    <img
      src={entry.src}
      alt=""
      width={size}
      height={size}
      draggable={false}
      style={{ width: size, height: size }}
      className={`object-contain shrink-0 select-none ${entry.mono ? 'logo-mono' : ''} ${className}`}
    />
  );
};
