import { defineConfig } from 'vitepress'

export default defineConfig({
  base: '/Corvex/',
  cleanUrls: true,
  locales: {
    root: {
      label: 'English',
      lang: 'en-US',
      title: 'Corvex',
      description: 'A self-hosted GitLab agent with persistent conversations',
      themeConfig: {
        nav: [
          { text: 'Home', link: '/' },
          {
            text: 'Guide',
            items: [
              { text: 'Getting started', link: '/guide' },
              { text: 'Using the console', link: '/console' },
              { text: 'What the agent can do', link: '/capabilities' },
            ],
          },
          {
            text: 'Reference',
            items: [
              { text: 'Configuration', link: '/configuration' },
              { text: 'Context management', link: '/context' },
              { text: 'HTTP API', link: '/http-api' },
            ],
          },
          { text: 'Architecture', link: '/architecture' },
          { text: 'Deployment', link: '/deployment' },
          { text: 'Operations', link: '/operations' },
        ],
        sidebar: [
          {
            text: 'Get started',
            items: [
              { text: 'Getting started', link: '/guide' },
              { text: 'Using the console', link: '/console' },
            ],
          },
          {
            text: 'Capabilities and concepts',
            items: [
              { text: 'What the agent can do', link: '/capabilities' },
              { text: 'Architecture and workflow', link: '/architecture' },
              { text: 'Context management', link: '/context' },
            ],
          },
          {
            text: 'Reference',
            items: [
              { text: 'Configuration reference', link: '/configuration' },
              { text: 'HTTP API reference', link: '/http-api' },
            ],
          },
          {
            text: 'Operations',
            items: [
              { text: 'Deployment', link: '/deployment' },
              { text: 'Runtime and operations', link: '/operations' },
            ],
          },
        ],
      },
    },
    'zh-CN': {
      label: '简体中文',
      lang: 'zh-CN',
      title: 'Corvex',
      description: '面向自托管 GitLab 的持久对话代理',
      themeConfig: {
        nav: [
          { text: '首页', link: '/zh-CN/' },
          {
            text: '指南',
            items: [
              { text: '快速开始', link: '/zh-CN/guide' },
              { text: '使用运维台', link: '/zh-CN/console' },
              { text: 'Agent 能力', link: '/zh-CN/capabilities' },
            ],
          },
          {
            text: '参考',
            items: [
              { text: '配置参考', link: '/zh-CN/configuration' },
              { text: '上下文管理', link: '/zh-CN/context' },
              { text: 'HTTP 接口', link: '/zh-CN/http-api' },
            ],
          },
          { text: '架构', link: '/zh-CN/architecture' },
          { text: '部署', link: '/zh-CN/deployment' },
          { text: '运维', link: '/zh-CN/operations' },
        ],
        sidebar: [
          {
            text: '开始',
            items: [
              { text: '快速开始', link: '/zh-CN/guide' },
              { text: '使用运维台', link: '/zh-CN/console' },
            ],
          },
          {
            text: '能力与概念',
            items: [
              { text: 'Agent 能力', link: '/zh-CN/capabilities' },
              { text: '架构与工作流程', link: '/zh-CN/architecture' },
              { text: '上下文管理', link: '/zh-CN/context' },
            ],
          },
          {
            text: '参考',
            items: [
              { text: '配置参考', link: '/zh-CN/configuration' },
              { text: 'HTTP 接口参考', link: '/zh-CN/http-api' },
            ],
          },
          {
            text: '运维',
            items: [
              { text: '部署', link: '/zh-CN/deployment' },
              { text: '运行环境与运维', link: '/zh-CN/operations' },
            ],
          },
        ],
      },
    },
  },
  themeConfig: {
    siteTitle: 'Corvex',
    search: {
      provider: 'local',
    },
    socialLinks: [
      { icon: 'github', link: 'https://github.com/axetroy/Corvex' },
    ],
  },
})