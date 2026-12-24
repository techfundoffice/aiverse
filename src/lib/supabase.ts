import { createClient } from '@supabase/supabase-js'

// Supabase configuration
const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || 'https://placeholder.supabase.co'
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY || 'placeholder-key'

// Create Supabase client (still used for sign-in only)
export const supabase = createClient(supabaseUrl, supabaseAnonKey)

// Tools and categories come from Cloudflare D1, through the AIverse API Worker.
export const API_URL =
  import.meta.env.VITE_API_URL || 'https://aiverse-top-agents-sync.webmaster-bc8.workers.dev'

export async function fetchTools(): Promise<Tool[]> {
  const res = await fetch(`${API_URL}/api/tools`)
  if (!res.ok) throw new Error(`Loading tools failed: ${res.status}`)
  return res.json()
}

export async function fetchCategories(): Promise<Category[]> {
  const res = await fetch(`${API_URL}/api/categories`)
  if (!res.ok) throw new Error(`Loading categories failed: ${res.status}`)
  return res.json()
}

// Database types
export interface Tool {
  id: number
  name: string
  description: string
  link: string
  category: string
  logo_url?: string
  screenshot_url?: string
  featured: boolean
  popularity_score: number
  source?: string
  created_at?: string
  updated_at?: string
  tags?: string[]
}

export interface Category {
  id: number
  name: string
  slug: string
  description?: string
  icon?: string
  tools_count: number
  created_at?: string
}

export interface UserProfile {
  id: string
  email?: string
  full_name?: string
  avatar_url?: string
  created_at?: string
  updated_at?: string
}

export interface UserSubmission {
  id: number
  user_id?: string
  name: string
  description: string
  link: string
  category: string
  logo_url?: string
  status: 'pending' | 'approved' | 'rejected'
  admin_notes?: string
  submitted_at?: string
  reviewed_at?: string
}

export interface UserFavorite {
  id: number
  user_id: string
  tool_id: number
  created_at?: string
}