---
"@axetroy/corvex": patch
---

沙箱后端的 bind mount source 自动从容器内路径映射到宿主路径（读取 /proc/self/mountinfo 最长匹配挂载点）。此前把 /data/corvex/... 直接传给宿主 daemon，在 ./corvex-data:/data/corvex 或命名卷部署下宿主并无该路径，导致 "bind source path does not exist" 使 run_command 完全不可用。
