import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { isOwnerAllowed, originUrl, parseGitHubRemote } from '../domain/gitHubRemote'

describe('parseGitHubRemote', () => {
  it('reads the HTTPS, SSH and ssh:// forms, with or without .git', () => {
    const expected = { owner: 'nc-helix', name: 'platform-dbs' }
    assert.deepEqual(parseGitHubRemote('https://github.com/nc-helix/platform-dbs.git'), expected)
    assert.deepEqual(parseGitHubRemote('https://github.com/nc-helix/platform-dbs'), expected)
    assert.deepEqual(parseGitHubRemote('git@github.com:nc-helix/platform-dbs.git'), expected)
    assert.deepEqual(parseGitHubRemote('ssh://git@github.com/nc-helix/platform-dbs.git'), expected)
    assert.deepEqual(parseGitHubRemote('https://token@github.com/nc-helix/platform-dbs.git'), expected)
  })

  it('ignores remotes not on github.com', () => {
    assert.equal(parseGitHubRemote('https://gitlab.com/nc-helix/platform-dbs.git'), undefined)
    assert.equal(parseGitHubRemote('/Users/dev/Code/local.git'), undefined)
  })
})

describe('originUrl', () => {
  it("reads origin's url, not another remote's", () => {
    const config = '[remote "upstream"]\n\turl = https://github.com/a/b.git\n[remote "origin"]\n\turl = https://github.com/c/d.git\n[branch "main"]\n\tremote = origin\n'
    assert.equal(originUrl(config), 'https://github.com/c/d.git')
  })

  it('is nothing without an origin', () => {
    assert.equal(originUrl('[core]\n\tbare = false\n'), undefined)
  })
})

describe('isOwnerAllowed', () => {
  it('allows every owner when the allowlist is empty', () => {
    assert.equal(isOwnerAllowed('anyone', []), true)
  })

  it('allows only listed owners otherwise, ignoring case', () => {
    assert.equal(isOwnerAllowed('nc-helix', ['NC-Helix']), true)
    assert.equal(isOwnerAllowed('jaredpalmer', ['UpsideRealty', 'nc-helix']), false)
  })
})
