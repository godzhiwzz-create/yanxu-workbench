// Shared by the command line, the research workspace and the role detail view.
globalThis.ResearchProviderPresets = Object.freeze({
  deepseek:{name:'DeepSeek',base:'https://api.deepseek.com',model:'deepseek-flash',models:['deepseek-flash','deepseek-v4-pro'],protocol:'chat-completions',key:'DEEPSEEK_API_KEY'},
  openai:{name:'OpenAI',base:'https://api.openai.com/v1',model:'gpt-4.1-mini',protocol:'chat-completions',key:'OPENAI_API_KEY'},
  dashscope:{name:'阿里云百炼（北京）',base:'https://dashscope.aliyuncs.com/compatible-mode/v1',model:'qwen-plus',protocol:'chat-completions',key:'DASHSCOPE_API_KEY'},
  anthropic:{name:'Anthropic Claude',base:'https://api.anthropic.com/v1',model:'claude-sonnet-4-6',protocol:'anthropic-messages',key:'ANTHROPIC_API_KEY'},
  minimax:{name:'MiniMax（中国）',base:'https://api.minimax.cn/anthropic',model:'MiniMax-M4',models:['MiniMax-M4','MiniMax-M3.1-Flash','MiniMax-M3'],protocol:'anthropic-messages',key:'MINIMAX_API_KEY'},
  kimi:{name:'Kimi（月之暗面）',base:'https://api.moonshot.cn/v1',model:'kimi-k3.1-pro',models:['kimi-k3.1-pro','kimi-k3.1-pro-highspeed','kimi-k3'],protocol:'chat-completions',key:'MOONSHOT_API_KEY'},
  qwen_vl:{name:'千问视觉（百炼北京）',base:'https://dashscope.aliyuncs.com/compatible-mode/v1',model:'qwen3-vl-plus',protocol:'chat-completions',key:'DASHSCOPE_API_KEY'},
  custom:{name:'自定义网关',base:'',model:'',protocol:'chat-completions'}
});
